import * as fs from "fs";
import type { Artifact } from "./artifact.js";

export interface AiFillResult {
  purpose: string;
  entry_function: string;
  public_api: string[];
  dependencies: string[];
  contracts: {
    input: string;
    output: string;
    side_effects: string;
  };
  notes: string;
  why: Record<string, string>;
  dont_touch: string[];
  known_risks: string[];
  changelog: Array<{
    date: string;
    change: string;
    why: string;
    next: string;
  }>;
}

const SYSTEM_PROMPT = `You are a code analysis expert. 
Analyze the provided source code and return a JSON object describing the module.
Return ONLY valid JSON, no markdown, no explanation.`;

function buildUserPrompt(sourceCode: string, filePath: string): string {
  return `Analyze this source file: ${filePath}

\`\`\`
${sourceCode.slice(0, 8000)}
\`\`\`

Return JSON with these exact fields:
{
  "purpose": "one sentence describing what this module does",
  "entry_function": "main public function signature, e.g. search(query: str) -> List[Result]",
  "public_api": ["list of public function signatures"],
  "dependencies": ["list of imported modules or classes this depends on"],
  "contracts": {
    "input": "what this module expects as input",
    "output": "what this module returns or produces",
    "side_effects": "e.g. writes to DB, sends events, or 'none'"
  },
  "notes": "non-obvious behavior, constraints, or gotchas",
  "why": {
    "key_decision_name": "explanation of why this unusual pattern exists — e.g. library bug, compliance rule, legacy constraint. Leave empty object {} if no unusual patterns found."
  },
  "dont_touch": ["list of specific lines, variables, or blocks that must not be changed and why, e.g. 'lines 47-52: Stripe webhook retry workaround'. Empty array if none."],
  "known_risks": ["list of things that could break if someone edits this file without context, e.g. 'Changing timeout value breaks CI tests'. Empty array if none."],
  "changelog": [
    {
      "date": "YYYY-MM-DD",
      "change": "What was changed in this module based on visible code patterns",
      "why": "Inferred reason for the change",
      "next": "Logical next step based on current code trajectory — what should happen next to this module"
    }
  ]
}`;
}

export interface TokenUsage {
  input: number;
  output: number;
  total: number;
}

interface CallResult {
  result: AiFillResult;
  usage: TokenUsage;
}

async function callOpenAI(
  sourceCode: string,
  filePath: string,
  apiKey: string,
  model: string
): Promise<CallResult> {
  const { OpenAI } = await import("openai");
  const client = new OpenAI({ apiKey });

  const response = await client.chat.completions.create({
    model: model || "gpt-4o-mini",
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: buildUserPrompt(sourceCode, filePath) },
    ],
    temperature: 0.1,
    max_tokens: 1024,
  });

  const text = response.choices[0]?.message?.content ?? "";
  const input = response.usage?.prompt_tokens ?? 0;
  const output = response.usage?.completion_tokens ?? 0;
  return {
    result: JSON.parse(text) as AiFillResult,
    usage: { input, output, total: input + output },
  };
}

async function callAnthropic(
  sourceCode: string,
  filePath: string,
  apiKey: string,
  model: string
): Promise<CallResult> {
  const Anthropic = (await import("@anthropic-ai/sdk")).default;
  const client = new Anthropic({ apiKey });

  const response = await client.messages.create({
    model: model || "claude-3-5-haiku-20241022",
    max_tokens: 1024,
    system: SYSTEM_PROMPT,
    messages: [
      { role: "user", content: buildUserPrompt(sourceCode, filePath) },
    ],
  });

  const block = response.content[0];
  const text = block.type === "text" ? block.text : "";
  const input = response.usage.input_tokens;
  const output = response.usage.output_tokens;
  return {
    result: JSON.parse(text) as AiFillResult,
    usage: { input, output, total: input + output },
  };
}

function mergeChangelog(
  existing: Artifact["changelog"],
  incoming: AiFillResult["changelog"]
): Artifact["changelog"] {
  if (!incoming || incoming.length === 0) return existing;
  const today = new Date().toISOString().slice(0, 10);
  const newEntries = incoming.map((e) => ({
    ...e,
    date: e.date === "YYYY-MM-DD" ? today : e.date,
  }));
  // Prepend new entries, avoid duplicates by change text
  const existingChanges = new Set(existing.map((e) => e.change));
  const filtered = newEntries.filter((e) => !existingChanges.has(e.change));
  return [...filtered, ...existing];
}

export interface AiFillArtifactResult {
  artifact: Artifact;
  usage: TokenUsage;
}

export async function aiFillArtifact(
  artifact: Artifact,
  provider: string,
  apiKey: string,
  model: string
): Promise<AiFillArtifactResult> {
  if (provider === "none" || !apiKey) {
    throw new Error("AI provider not configured. Set artifacto.aiProvider and artifacto.apiKey in settings.");
  }

  if (!fs.existsSync(artifact.file)) {
    throw new Error(`Source file not found: ${artifact.file}`);
  }

  const sourceCode = fs.readFileSync(artifact.file, "utf-8");
  let callResult: CallResult;

  if (provider === "openai") {
    callResult = await callOpenAI(sourceCode, artifact.file, apiKey, model);
  } else if (provider === "anthropic") {
    callResult = await callAnthropic(sourceCode, artifact.file, apiKey, model);
  } else {
    throw new Error(`Unknown AI provider: ${provider}`);
  }

  const { result, usage } = callResult;

  return {
    artifact: {
      ...artifact,
      purpose: result.purpose,
      entry_function: result.entry_function,
      public_api: result.public_api,
      dependencies: result.dependencies,
      contracts: result.contracts,
      notes: result.notes,
      why: result.why ?? {},
      dont_touch: result.dont_touch ?? [],
      known_risks: result.known_risks ?? [],
      changelog: mergeChangelog(artifact.changelog ?? [], result.changelog ?? []),
      stale: false,
      stale_reason: undefined,
    },
    usage,
  };
}
