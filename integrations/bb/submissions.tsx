import React, { useCallback, useEffect, useRef, useState } from "react";
import { useRealtime, useRpc, useSdk } from "@get-bb/plugin-sdk/app";
import type { rpc, Submission } from "./contract.ts";
import { categoryLabel } from "./exposure.ts";

const outcomes = {
  blocked: "Blocked",
  warned: "Warning · allowed",
  incomplete: "Inspection incomplete",
  excepted: "Exception applied",
  invalid: "Invalid bb.toml · exceptions disabled",
} satisfies Record<Submission["outcome"], string>;

export function Submissions({ id }: { id: string }) {
  const client = useRpc<typeof rpc>();
  const [data, set] = useState<{
    project: string;
    entries: Submission[];
  } | null>();
  const [picker, openPicker] = useState(false);
  const seq = useRef(0);
  const refresh = useCallback(() => {
    const ticket = ++seq.current;
    void client
      .call("submissions", { id })
      .then((result) => {
        if (ticket === seq.current) set(result);
      })
      .catch(() => {
        if (ticket === seq.current) set(null);
      });
  }, [client, id]);
  useRealtime("submissions", refresh);
  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 30000);
    return () => {
      ++seq.current;
      clearInterval(timer);
    };
  }, [refresh]);
  return (
    <section>
      <h3>Plugin submissions</h3>
      <p>
        Warnings, blocks and exceptions from this project in the last 15
        minutes. A blocked request may have no chat event.
      </p>
      {!data ? (
        <p>{data === null ? "History unavailable" : "Loading…"}</p>
      ) : (
        <>
          <code>{data.project}</code>
          {data.entries.length === 0 && <p>No recent decisions.</p>}
          {data.entries.map((entry, i) => (
            <div className="submission" key={i}>
              <div className="line">
                <strong>{outcomes[entry.outcome]}</strong>
                <time>{new Date(entry.at).toLocaleTimeString()}</time>
              </div>
              <div>
                {entry.plugin}
                {entry.operation && " · " + entry.operation}
              </div>
              {entry.kind && (
                <p>
                  {categoryLabel(entry.kind)} · line {entry.line}
                  {entry.presets && " · " + entry.presets.join(", ")}
                </p>
              )}
            </div>
          ))}
          <p>
            Manage personal exceptions on the BB server in{" "}
            <code>~/.config/ai-privacy-guard/bb.toml</code>
          </p>
          <details onToggle={(e) => openPicker(e.currentTarget.open)}>
            <summary>Choose project and plugin IDs</summary>
            {picker && <ScopePicker project={data.project} />}
          </details>
        </>
      )}
    </section>
  );
}

function ScopePicker({ project }: { project: string }) {
  const sdk = useSdk();
  const [choices, set] = useState<{
    projects: { name: string; id: string }[];
    plugins: { name: string | null; id: string }[];
  } | null>();
  const [ids, select] = useState({
    projects: [project],
    plugins: [] as string[],
  });
  useEffect(() => {
    let active = true;
    Promise.all([
      sdk.projects.list({ includePersonal: true }),
      sdk.plugins.list(),
    ])
      .then(([projects, result]) => {
        if (active) set({ projects, plugins: result.plugins });
      })
      .catch(() => {
        if (active) set(null);
      });
    return () => {
      active = false;
    };
  }, [sdk]);
  if (!choices)
    return <p>{choices === null ? "IDs unavailable" : "Loading…"}</p>;
  return (
    <>
      {(["projects", "plugins"] as const).map((key) => (
        <label key={key}>
          {key}
          <select
            multiple
            value={ids[key]}
            onChange={(event) =>
              select({
                ...ids,
                [key]: Array.from(
                  event.currentTarget.selectedOptions,
                  (o) => o.value,
                ),
              })
            }
          >
            {choices[key].map((item) => (
              <option key={item.id} value={item.id}>
                {item.name && item.name + " · "}
                {item.id}
              </option>
            ))}
          </select>
        </label>
      ))}
      {ids.plugins.length > 0 && ids.projects.length > 0 && (
        <>
          <p>
            Copy these two lines into a rule. All selected combinations apply.
          </p>
          <pre>
            projects = {JSON.stringify(ids.projects)}
            {"\n"}plugins = {JSON.stringify(ids.plugins)}
          </pre>
        </>
      )}
    </>
  );
}
