import React, { useEffect, useRef, useState } from "react";
import { useRpc, useSettings } from "@get-bb/plugin-sdk/app";
import type { VaultInput, VaultResult, rpc } from "./contract.ts";

export function VaultPanel({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  return (
    <section>
      <button aria-expanded={open} onClick={() => setOpen(!open)}>
        Finding vault
      </button>
      {open && <Controls key={id} id={id} />}
    </section>
  );
}

function Controls({ id }: { id: string }) {
  const client = useRpc<typeof rpc>();
  const { values } = useSettings();
  const [data, setData] = useState<VaultResult>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [confirm, setConfirm] = useState<"adopt" | "backfill" | "confirm">();
  const [scope, setScope] = useState("all");
  const [days, setDays] = useState("30");
  const [session, setSession] = useState("");
  const ticket = useRef(0);
  const running = useRef(false);
  async function send(
    action: VaultInput["action"],
    extra: Partial<VaultInput> = {},
  ) {
    if (running.current) return;
    running.current = true;
    const token = ++ticket.current;
    setFailed(false);
    setBusy(true);
    setConfirm(undefined);
    try {
      const next = await client.call("vault", {
        id,
        action,
        ...(action !== "status" && { vault: data?.id }),
        ...extra,
      });
      if (token !== ticket.current) return;
      if (action !== "status" && next.id !== data?.id) throw new Error();
      setData(next);
      if (next.token) setConfirm("confirm");
    } catch {
      if (ticket.current === token) {
        setFailed(true);
        setData(undefined);
      }
    } finally {
      if (ticket.current === token) {
        running.current = false;
        setBusy(false);
      }
    }
  }
  useEffect(() => {
    void send("status");
    return () => {
      ticket.current++;
      running.current = false;
    };
  }, []);
  const target: VaultInput["scope"] =
    scope === "all"
      ? { all: true }
      : scope === "age"
        ? { older_than: Number(days) }
        : { session: session || data?.session || "" };
  const valid =
    scope === "all" ||
    (scope === "age"
      ? /^[1-9]\d{0,4}$/.test(days) && Number(days) <= 36500
      : /^[a-f0-9-]{36}$/i.test(session || data?.session || ""));
  return (
    <div style={{ overflowWrap: "anywhere" }}>
      {busy && <p role="status">Checking server vault…</p>}
      {failed && (
        <p role="alert">
          Vault unavailable or changed. Check the server CLI and refresh before
          retrying.
        </p>
      )}
      {!busy && data && (
        <>
          {data.status === "unconfigured" ? (
            <p>
              Not configured. Use privacy-guard vault keygen and vault init on
              the server. Keep private keys outside BB.
            </p>
          ) : data.status === "plaintext" ? (
            <p>
              BB requires an encrypted store. Select the original encrypted
              vault on the server and refresh. Plaintext history is available
              only through the CLI.
            </p>
          ) : data.status === "incompatible" ? (
            <p>Incompatible CLI. Update Privacy Guard on the server.</p>
          ) : (
            <>
              <p>
                Server vault ·{" "}
                {data.status === "enabled" ? "Ready" : "Recording paused"}
                <br />
                <code>{data.id}</code>
              </p>
              <details>
                <summary>Readers and keys</summary>
                {data.recipients?.map((r) => (
                  <p key={r.fingerprint}>
                    <code>{r.fingerprint}</code>
                    <br />
                    {r.verified ? "Verified" : "Awaiting first use"}
                  </p>
                ))}
                <p>
                  Use the reader or privacy-guard vault enroll and approve. Use
                  vault rotate or vault revoke with a local key. Refresh after
                  changes.
                </p>
              </details>
              {data.session && (
                <p>
                  Thread session · <code>{data.session}</code>
                </p>
              )}
              {data.incomplete && (
                <p role="status">
                  Evidence coverage incomplete. Some occurrences may have
                  metadata only.
                </p>
              )}
              {confirm ? (
                <div role="group">
                  {confirm === "adopt" ? (
                    <p>
                      Move thread {id} to this vault? Existing records transfer
                      as metadata. Future findings can include encrypted values
                      and nearby context.
                    </p>
                  ) : confirm === "backfill" ? (
                    <p>
                      Inspect available history for {id}? This may store
                      previously cleared findings, values and context again.
                    </p>
                  ) : (
                    <>
                      <p>
                        Remove {data.count} findings across {data.sessions}{" "}
                        sessions ·{" "}
                        {data.scope === "all"
                          ? "All records"
                          : data.scope &&
                            ("before" in data.scope
                              ? "Before " +
                                new Date(data.scope.before * 1000).toISOString()
                              : "Session " + data.scope.session)}
                      </p>
                      {data.includesOtherOrigins && (
                        <p role="alert">This includes non-BB records.</p>
                      )}
                      <p>
                        Logical removal only. Original events and backups
                        remain.
                      </p>
                    </>
                  )}
                  <button
                    onClick={() =>
                      void send(
                        confirm,
                        confirm === "confirm" ? { token: data.token } : {},
                      )
                    }
                  >
                    {confirm === "confirm"
                      ? "Confirm cleanup"
                      : confirm === "adopt"
                        ? "Confirm adoption"
                        : "Confirm history capture"}
                  </button>
                  <button
                    onClick={() => {
                      setConfirm(undefined);
                      setData({ ...data, token: undefined, count: undefined });
                    }}
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <>
                  {data.adopted ? (
                    <button
                      disabled={
                        !values?.enabled ||
                        values.auditMode === "off" ||
                        data.status !== "enabled"
                      }
                      onClick={() => setConfirm("backfill")}
                    >
                      Capture history
                    </button>
                  ) : (
                    <button onClick={() => setConfirm("adopt")}>
                      {data.pending ? "Retry adoption" : "Adopt this thread"}
                    </button>
                  )}
                  <p>Clean up this server vault</p>
                  <select
                    aria-label="Cleanup scope"
                    value={scope}
                    onChange={(e) => setScope(e.target.value)}
                  >
                    <option value="all">All records</option>
                    <option value="age">Older than</option>
                    <option value="session">One session</option>
                  </select>
                  {scope === "age" && (
                    <label>
                      Days{" "}
                      <input
                        type="number"
                        min={1}
                        max={36500}
                        value={days}
                        onChange={(e) => setDays(e.target.value)}
                      />
                    </label>
                  )}
                  {scope === "session" && (
                    <label>
                      Session UUID{" "}
                      <input
                        placeholder={data.session}
                        value={session}
                        onChange={(e) => setSession(e.target.value)}
                      />
                    </label>
                  )}
                  <button
                    disabled={!valid}
                    onClick={() => void send("preview", { scope: target })}
                  >
                    Preview cleanup
                  </button>
                  {data.count !== undefined && !data.token && (
                    <p role="status">
                      {data.count
                        ? data.count + " findings removed."
                        : "No matching findings."}
                    </p>
                  )}
                </>
              )}
            </>
          )}
        </>
      )}
      <button disabled={busy} onClick={() => void send("status")}>
        Refresh vault
      </button>
    </div>
  );
}
