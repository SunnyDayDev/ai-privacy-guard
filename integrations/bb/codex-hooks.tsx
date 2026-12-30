import React, { useState, useRef } from "react";
import { useRpc, useBbNavigate, useSdk } from "@get-bb/plugin-sdk/app";
import type { rpc } from "./contract.ts";
import type { TrustReport } from "./codex-trust.ts";

const labels = {
  trusted: "Trusted",
  untrusted: "Untrusted",
  modified: "Modified",
  managed: "Policy managed",
  unknown: "Unknown",
  "not-listed": "Not listed",
};

function EventStatus({ state }: { state: TrustReport[keyof TrustReport] }) {
  if (!("enabled" in state)) return <span>{labels[state.trust]}</span>;
  const review = state.trust === "untrusted" || state.trust === "modified";
  return (
    <span className={review || !state.enabled ? "conflict" : undefined}>
      {labels[state.trust]} · {state.enabled ? "Enabled" : "Disabled"}
      {review ? " · Review" : ""}
    </span>
  );
}

type Check =
  "idle" | "loading" | "failed" | { report: TrustReport; time: string };

export function CodexHooks({
  project,
  threadId,
  canLaunch,
}: {
  project: { id: string; hostId: string; path: string };
  threadId: string;
  canLaunch: boolean;
}) {
  const client = useRpc<typeof rpc>();
  const navigate = useBbNavigate();
  const sdk = useSdk();
  const launching = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [check, setCheck] = useState<Check>("idle");
  const { id, hostId, path } = project;
  async function open() {
    if (launching.current || !canLaunch) return;
    launching.current = true;
    setBusy(true);
    setError("");
    let terminalId: string | undefined;
    try {
      terminalId = await client.call("openCodex", {
        id,
        hostId,
        path,
        threadId,
      });
      if (!(await navigate.experimental_openTerminal({ terminalId })))
        throw new Error();
    } catch {
      if (terminalId) {
        try {
          await sdk.terminals.close({ terminalId, mode: "if-clean" });
          setError("Could not display the Codex terminal.");
        } catch {
          setError(
            "Could not display the Codex terminal. It may still be open.",
          );
        }
      } else
        setError("Could not start Codex. Refresh folders and check the host.");
    } finally {
      launching.current = false;
      setBusy(false);
    }
  }
  async function refresh() {
    setCheck("loading");
    try {
      const report = await client.call("codexTrust", {
        threadId,
        id,
        hostId,
        path,
      });
      setCheck({ report, time: new Date().toLocaleTimeString() });
    } catch {
      setCheck("failed");
    }
  }
  return (
    <div className="codex-hooks">
      <div className="line">
        <strong>Codex trust</strong>
        <button disabled={check === "loading"} onClick={refresh}>
          {check === "idle"
            ? "Check trust"
            : check === "failed"
              ? "Retry check"
              : check === "loading"
                ? "Checking trust…"
                : "Refresh trust"}
        </button>
      </div>
      <div role="status">
        {check === "idle" && <span>Not checked</span>}
        {check === "failed" && (
          <span className="conflict">
            Trust unavailable. Check Codex on this host.
          </span>
        )}
        {typeof check === "object" && (
          <>
            {Object.entries(check.report).map(([event, state]) => (
              <div key={event} className="line">
                {event}
                <EventStatus state={state} />
              </div>
            ))}
            <small>
              Host settings at {check.time}. A session may use different
              settings. This check cannot confirm a hook ran.
            </small>
          </>
        )}
      </div>
      {canLaunch ? (
        <>
          <div className="buttons">
            <button disabled={busy} onClick={open}>
              Open Codex
            </button>
          </div>
          <p>
            Enter /hooks at the Codex prompt, review the Guard handlers, then
            refresh trust here. Codex may offer review at startup. Trusted
            startup hooks may run and BB may retain terminal output.
          </p>
        </>
      ) : (
        <p>
          Open the matching project in its own thread. Run codex in that folder
          and enter /hooks.
        </p>
      )}
      {error && (
        <p role="alert">
          {error} Run codex in the selected folder and enter /hooks.
        </p>
      )}
    </div>
  );
}
