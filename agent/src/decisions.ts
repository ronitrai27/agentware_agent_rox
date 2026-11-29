// One yes/no question to the OpenAI Decisions API (gpt-6-luna): the probability that the answer
// is yes. Shared by the input guardrail and the context compaction. Code decides what to do with
// the number; the model never sees it.

export type Predicate = {
  name: string;
  instructions: string;
};

export async function predicateProbability(
  question: Predicate,
  input: string,
  signal: AbortSignal,
): Promise<number> {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) throw new Error("OPENAI_API_KEY is not set on the server");
  const res = await fetch("https://api.openai.com/v1/decisions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "gpt-6-luna",
      input: input.slice(0, 8_000),
      questions: [{ type: "predicate", ...question }],
    }),
    signal,
  });
  const json = (await res.json().catch(() => ({}))) as {
    answers?: { type: string; probability?: number }[];
    error?: { message?: string };
  };
  if (!res.ok)
    throw new Error(
      `the Decisions API answered ${res.status}: ${json.error?.message ?? "no detail"}`,
    );
  const a = json.answers?.[0];
  if (a?.type !== "predicate" || typeof a.probability !== "number")
    throw new Error(`the Decisions API gave no answer (${a?.type ?? "none"})`);
  return a.probability;
}
