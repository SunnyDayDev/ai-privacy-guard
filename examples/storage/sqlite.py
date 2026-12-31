#!/usr/bin/python3 -I
"""Standalone SQLite provider 1.0.0 for Privacy Guard Storage API v1."""
import base64
import json
import os
import sqlite3
import stat
import sys
import uuid

LIMIT = 12 * 1024 * 1024
ROW = 8 * 1024 * 1024
DATABASE = "storage.sqlite"


def check(ok):
    if not ok:
        raise ValueError()


def distinct(pairs):
    result = dict(pairs)
    check(len(result) == len(pairs))
    return result


def read_request():
    raw = sys.stdin.buffer.readline(LIMIT + 1)
    check(len(raw) <= LIMIT and raw.endswith(b"\n"))
    request = json.loads(raw.decode("utf-8"), object_pairs_hook=distinct)
    version = request.pop("version")
    check(type(version) is int and version == 1)
    request_id = request.pop("id")
    check(str(uuid.UUID(request_id)) == request_id and uuid.UUID(request_id).int)
    return request_id, request.pop("op"), request


def respond(request_id, result):
    message = dict(version=1, id=request_id, result=result)
    data = json.dumps(message, separators=(",", ":")).encode() + b"\n"
    check(len(data) <= LIMIT)
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()


def valid_key(key, minimum=1):
    return (isinstance(key, str) and minimum <= len(key) <= 128
            and all(33 <= ord(c) <= 126 for c in key))


def execute(db, op, args):
    if op == "keys":
        check(set(args) == {"prefix", "after"})
        prefix, after = args["prefix"], args["after"]
        check(valid_key(prefix, minimum=0))
        check(after is None or (valid_key(after) and after.startswith(prefix)))
        rows = db.execute(
            "SELECT name FROM rows WHERE name >= ? AND name < ? AND name > ? "
            "ORDER BY name LIMIT 256", (prefix, prefix + "\x7f", after or ""))
        result = [row[0] for row in rows]
        check(all(valid_key(key) for key in result))
        return result

    key = args["key"]
    check(valid_key(key))
    if op == "put":
        check(set(args) == {"key", "value"})
        encoded = args["value"]
        data = base64.b64decode(encoded, validate=True)
        check(len(data) <= ROW and base64.b64encode(data).decode() == encoded)
        db.execute("INSERT OR REPLACE INTO rows VALUES (?, ?)", (key, data))
        return True
    check(set(args) == {"key"})
    if op == "get":
        row = db.execute("SELECT value FROM rows WHERE name = ?", (key,)).fetchone()
        if row is None:
            return None
        check(len(row[0]) <= ROW)
        return base64.b64encode(row[0]).decode()
    check(op == "remove")
    db.execute("DELETE FROM rows WHERE name = ?", (key,))
    return True


def transaction():
    os.umask(0o077)
    request_id, op, args = read_request()
    check(op == "begin" and set(args) == {"create"} and type(args["create"]) is bool)
    create = args["create"]
    if create:
        os.close(os.open(DATABASE, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
    info = os.lstat(DATABASE)
    check(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid()
          and info.st_nlink == 1 and not info.st_mode & 0o077)
    db = sqlite3.connect("file:storage.sqlite?mode=rw", uri=True, timeout=1,
                         isolation_level=None)
    try:
        db.execute("PRAGMA trusted_schema = OFF")
        db.execute("PRAGMA temp_store = MEMORY")
        db.execute("PRAGMA synchronous = EXTRA")
        db.execute("BEGIN IMMEDIATE")
        if create:
            db.execute("CREATE TABLE rows (name TEXT PRIMARY KEY, value BLOB NOT NULL)")
            db.execute("PRAGMA user_version = 1")
        else:
            check(db.execute("PRAGMA user_version").fetchone() == (1,))
        respond(request_id, True)
        while True:
            request_id, op, args = read_request()
            if op in ("commit", "abort"):
                check(not args)
                db.execute("COMMIT" if op == "commit" else "ROLLBACK")
                respond(request_id, True)
                return
            respond(request_id, execute(db, op, args))
    finally:
        db.close()  # Rolls back an unfinished transaction on EOF or error.


if __name__ == "__main__":
    try:
        transaction()
    except Exception:
        sys.exit(2)
