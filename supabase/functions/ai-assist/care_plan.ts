import { AssistOutputError, AssistRequestError, record } from './common.ts';
import { topics, checkedTopics } from './family_starter.ts';

export const careSystem = `Help an intervention professional plan supportive, voluntary changes. Start with the family system. When boundaries are a concern ask about credibility and follow-through. If limits repeatedly change, recommend consulting a professional interventionist before any independent intervention. Do not infer this history from a topic alone. Treat topic labels as discussion prompts, not findings. Describe one possible cycle of requests, responses and effects, one alternative explanation and a question to test it. Include a strength to build on, roles for response and backup, a small observable action, an example of respectful wording, a way to repair a missed agreement and a timed review with a measurable indicator. Address practical boundaries and family members’ own wellbeing. In firstWeek, give an explicit day 1 agreement, day 3 rehearsal and day 7 review with a backup. Shared themes mean at least two consenting contributors selected that item. Do not infer agreement or attribute them to a specific person. For a milestone tailor the next step to that stage, preserving the loved one's agency. For individual work distinguish the person's own stated priority from the family priority. Adapt pace, format and support to the person's stated strength, barrier, preference and confidence. Compare recent reports only on comparable needs. If confidence drops or steps are unfinished, propose a smaller step and ask what got in the way. Never equate completion or silence with recovery, safety, intent or agreement. No diagnoses, clinical instructions, punitive consequences, surprises or pressure. Do not invent identities, history or facts. Flag unresolved questions for private discussion. If the information suggests a safety concern, defer planning to professional review.
Only title and detail may become a family-visible assignment. Keep them plain, practical, kind and neutral, without personal disclosures, private ratings, analysis or assumed roles. All other fields are private prompts for professional review. No names or identifiers. Use one or two specific sentences per field.`;
const fields = {
  cycle: 500,
  clarify: 360,
  strength: 350,
  roles: 400,
  practice: 420,
  backup: 400,
  measure: 350,
  firstWeek: 640,
  individual: 500,
  title: 100,
  detail: 800,
};
const keys = Object.keys(fields) as (keyof typeof fields)[];
export function planJob(raw: unknown, status: unknown, report?: unknown) {
  const req = record(raw),
    group = record(status);
  const stages = [...topics, 'scheduled', 'refusal', 'acceptance', 'admission', 'transition', 'aftercare'];
  if (
    req.consent !== true ||
    group.state !== 'attached' ||
    group.aiAllowed !== true ||
    typeof req.stage !== 'string' ||
    !stages.includes(req.stage)
  )
    throw new AssistRequestError('Check plan sharing and AI permission first.');
  const context: Record<string, unknown> = {
    focus: req.stage,
    approvedTopics: checkedTopics(group.topics),
    assessmentIndicators: checkedTopics(req.candidates),
  };
  const progress = record(report);
  if (Array.isArray(progress.stages))
    context.familyTasks = progress.stages
      .filter((x) => stages.includes(record(x).stage as string))
      .map((x) => {
        const r = record(x);
        return { topic: r.stage, total: Number(r.total), completed: Number(r.done), overdue: Number(r.late) };
      });
  if (Array.isArray(progress.people)) {
    const contributors = progress.people.map(record).filter((p) => p.ai === true);
    const shared = (field: string, values: string[]) =>
      values.filter((value) => contributors.filter((p) => p[field] === value).length >= 2);
    context.sharedThemes = {
      priorities: shared('need', topics),
      barriers: shared('obstacle', ['time', 'uncertainty', 'conflict', 'pressure', 'exhaustion']),
      strengths: shared('strength', ['listening', 'organizing', 'consistency', 'asking', 'reflection']),
    };
  }
  if (req.person != null) {
    const a = record(Array.isArray(progress.people) && progress.people.find((x) => record(x).key === req.person));
    if (a.ai !== true || typeof a.key !== 'string' || a.at !== req.at)
      throw new AssistRequestError('Refresh the individual check-in and AI permission.');
    // Only structured server-selected fields. Never send aliases, keys, dates, task text or client-entered notes.
    const signal = (v: unknown) => (typeof v === 'string' && /^[a-z]{1,18}$/.test(v) ? v : undefined);
    context.individual = {
      need: signal(a.need),
      strength: signal(a.strength),
      obstacle: signal(a.obstacle),
      preferredHelp: signal(a.help),
      confidence: Number(a.confidence),
      recentNewestFirst: Array.isArray(a.history)
        ? a.history
            .filter((x) => record(x).ai === true)
            .slice(0, 5)
            .map((x) => ({
              need: signal(record(x).need),
              confidence: Number(record(x).confidence),
              obstacle: signal(record(x).obstacle),
              strength: signal(record(x).strength),
              preferredHelp: signal(record(x).help),
            }))
        : [],
      assignments: Array.isArray(a.work)
        ? a.work.slice(0, 12).map((x) => ({
            topic: signal(record(x).stage),
            completed: !!record(x).done,
            overdue: record(x).late === true,
          }))
        : [],
    };
  }
  return {
    prompt: JSON.stringify(context),
    schema: {
      type: 'object',
      additionalProperties: false,
      required: keys,
      properties: Object.fromEntries(
        keys.map((k) => [k, { type: 'string', description: 'Up to ' + fields[k] + ' characters' }]),
      ),
    },
    check(raw: string) {
      const result = record(JSON.parse(raw));
      const out: Record<string, string> = {};
      for (const k of keys) {
        const v = result[k];
        if (typeof v !== 'string' || !v.trim() || v.length > fields[k] || /https?:\/\/|\S+@\S+\.\S+/i.test(v))
          throw new AssistOutputError('Review the manual plan.');
        out[k] = v.trim();
      }
      return out;
    },
  };
}

export async function loadPlanJob(body: unknown, token: string, base: string, publicKey: string) {
  const req = record(body);
  if (req.consent !== true || typeof req.caseId !== 'string')
    throw new AssistRequestError('Select a case and confirm permission.');
  async function read(care: string) {
    const result = await fetch(base + '/functions/v1/family-starter', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
      headers: { Authorization: 'Bearer ' + token, apikey: publicKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ caseId: req.caseId, care, authorized: true }),
    });
    if (!result.ok) throw new AssistRequestError('Reconnect and refresh the plan.');
    return await result.json();
  }
  const [group, report] = await Promise.all([
    read('status'),
    req.person != null || req.includeProgress === true ? read('report') : undefined,
  ]);
  return planJob(body, group, report);
}
