/**
 * What you've sent the DM this fight, and how they answered (Plan 161). A waiting call can be
 * taken back; an answer stays for a few minutes and then drops off.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Hourglass, X } from "lucide-react";

import { playApi, type TurnCallView } from "../../api/play";
import { friendlyApiError } from "../../api/errors";
import { callAnswer } from "./acts";
import { usePlayer } from "./playerContext";
import { Panel } from "./ui";

export default function CallsPanel() {
  const { pcId, notify, combat } = usePlayer();
  const qc = useQueryClient();
  const { data: calls = [] } = useQuery({
    queryKey: ["play-calls", pcId],
    queryFn: () => playApi.calls(pcId),
    // The live stream says when one is answered; this is the net under it.
    refetchInterval: (q) => ((q.state.data ?? []).some((c) => c.status === "waiting") ? 8000 : combat?.in_combat ? 30000 : false),
  });
  const back = useMutation({
    mutationFn: (id: string) => playApi.withdrawCall(pcId, id),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["play-calls", pcId] }),
    onError: (e) => notify(friendlyApiError((e as Error).message, "Couldn't take that back.")),
  });
  if (calls.length === 0) return null;
  return (
    <Panel style={{ gap: 0, padding: "10px 12px" }}>
      <h2 style={{ margin: "0 0 4px", fontSize: 13, fontWeight: 500, color: "var(--muted)" }}>Sent to the DM</h2>
      {calls.map((c, i) => (
        <Row key={c.id} call={c} last={i === calls.length - 1} onBack={() => back.mutate(c.id)} busy={back.isPending} />
      ))}
    </Panel>
  );
}

function Row({ call, last, onBack, busy }: { call: TurnCallView; last: boolean; onBack: () => void; busy: boolean }) {
  const waiting = call.status === "waiting";
  const no = call.status === "refused";
  const icon = waiting ? <Hourglass size={16} color="var(--amber-text)" /> : no ? <X size={16} color="var(--danger-text)" /> : <Check size={16} color="var(--teal)" />;
  const sent = [call.attack_total != null ? `${call.attack_total} to hit` : null, call.amount != null ? `${call.amount} ${call.effect === "heal" ? "healing" : "damage"}` : null].filter(Boolean).join(" · ");
  return (
    <div data-testid="call-row" data-status={call.status} style={{ display: "flex", alignItems: "flex-start", gap: 10, padding: "8px 0", borderBottom: last ? "none" : "1px solid var(--border)" }}>
      <span aria-hidden style={{ marginTop: 3 }}>{icon}</span>
      <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
        <span style={{ fontWeight: 600, overflowWrap: "anywhere" }}>
          {call.name}
          {call.targets.length > 0 && <span style={{ fontWeight: 400, color: "var(--text2)" }}> at {call.targets.join(", ")}</span>}
        </span>
        {waiting && sent && <span className="num" style={{ fontSize: 13, color: "var(--text2)" }}>{sent}</span>}
        <span style={{ fontSize: 14, color: waiting ? "var(--amber-text)" : no ? "var(--danger-text)" : "var(--text)" }}>{callAnswer(call)}</span>
      </div>
      {waiting && (
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={onBack} style={{ minHeight: 40, fontSize: 14 }}>
          Take back
        </button>
      )}
    </div>
  );
}
