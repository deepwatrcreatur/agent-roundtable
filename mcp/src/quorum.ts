import type {
  QuorumReport, RunRoundResult, SatisfactionMarker, SeatQuorumStatus,
} from "./types.js";

export function parseSatisfactionMarkers(text: string): SatisfactionMarker[] {
  const pattern = /\[\s*(?:(satisfied|no objection)|(satisfied-conditional|needs more evidence)\s*:\s*([^\]]+))\s*\]/gi;
  const markers: SatisfactionMarker[] = [];
  for (const [raw, simple, qualified, detail] of text.matchAll(pattern)) {
    if (qualified && !detail.trim()) continue;
    const kind = (simple ?? qualified).toLowerCase().replaceAll(" ", "-") as SatisfactionMarker["kind"];
    markers.push({ kind, raw, ...(qualified && { detail: detail.trim() }) });
  }
  return markers;
}

export function checkQuorum(round: RunRoundResult): QuorumReport {
  const blocking = new Set(round.missingOrFailedSeats);
  const missing = new Set<SeatQuorumStatus["seat"]>();
  const conditions: QuorumReport["conditions"] = [];
  const seats = round.turns.map<SeatQuorumStatus>(({ seat, status, output }) => {
    const markers = parseSatisfactionMarkers(output);
    const kinds = new Set(markers.map(marker => marker.kind));
    const effectiveStatus = status !== "ok" || !markers.length ? "missing"
      : kinds.has("needs-more-evidence") ? "needs-more-evidence"
      : kinds.has("satisfied-conditional") ? "satisfied-conditional"
      : kinds.has("satisfied") ? "satisfied" : "no-objection";

    if (effectiveStatus === "missing") missing.add(seat);
    if (effectiveStatus === "missing" || effectiveStatus === "needs-more-evidence") {
      blocking.add(seat);
    }
    for (const marker of markers) {
      if (status === "ok" && marker.kind === "satisfied-conditional" && marker.detail) {
        conditions.push({ seat, condition: marker.detail });
      }
    }
    return { seat, turnStatus: status, markers, effectiveStatus };
  });

  const quorumMet = !round.degraded && seats.length > 0 && missing.size === 0
    && round.missingOrFailedSeats.length === 0;
  const canClose = quorumMet && blocking.size === 0;
  return {
    quorumMet, degraded: round.degraded, canClose, needsAnotherRound: !canClose,
    blockingSeats: [...blocking], missingMarkerSeats: [...missing], conditions, seats,
  };
}
