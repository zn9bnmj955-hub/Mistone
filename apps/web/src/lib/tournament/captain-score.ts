import { uuidFrom } from "./op-id";

/**
 * Operation id of the score validated by two captains (audit 38): derived from the match, the
 * score and the two entries that agree. When both captains send the same score at the same
 * time, each one sees the other's entry and both run the same operation, which the database
 * applies once. A match reopened then entered again gets new entries, hence a new operation.
 */
export function captainScoreOpId(matchId: string, scoreA: number, scoreB: number, submissionIds: [string, string]): string {
  const pair = [...submissionIds].sort().join(":");
  return uuidFrom(`captain-score:${matchId}:${scoreA}-${scoreB}:${pair}`);
}
