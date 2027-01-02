/**
 * PO 2027-01-02: what an Open Mic take with NO measured step shows under "What to improve". It replaces the 2026-12-23 rule
 * (#40: the AI's tip hidden) for this one case only; a measured step always comes first, and Focus Points is unchanged.
 *
 *  - The AI's own saved tip, shown as its own words and never as a measurement, and never about fillers, pace or pauses: those are
 *    measured, so only the take's own measurements may give that advice, and fillers never choose a step (R7).
 *  - With no such tip, one sentence, only when the pace AND the silence were both measured and are both on target.
 *  - Otherwise nothing: the caller keeps its own message.
 *
 * Fail closed (Sam's review of f936acfad): a list of forbidden words lets through any delivery advice it did not foresee, so a tip is
 * shown only when its WHOLE wording is an instruction to add, name, move or cut a part of the message: a content verb, then a part
 * of the message as its object, then only where or what it is about. Anything else, clear or not, is hidden. Pure.
 */
export const AI_TIP_NOT_MEASURED_COPY = 'AI suggestion, not measured.';
export const OPEN_MIC_ON_TRACK_COPY = 'Pace and pauses are on track. Practice again and compare the two takes.';

/** What a speaker can do to a part of the message. Ways of speaking ("say", "speak", "deliver", "leave", "make") are not here. */
const VERB = '(?:re)?(?:add|ask|back|cite|clarify|compare|cut|define|describe|drop|explain|give|include|introduce|lead|mention|move|name|offer|order|open|begin|start|end|close|finish|preview|put|quantify|remove|repeat|replace|share|shorten|show|signpost|specify|split|state|summari[sz]e|support|tie|trim|link|connect|use)';
const GERUND = '(?:re)?(?:adding|asking|citing|comparing|defining|describing|explaining|giving|introducing|moving|naming|offering|sharing|showing|stating|summari[sz]ing)';
/** The parts of a message. Words, phrasing, voice, emphasis, room and the like are how it is said, so they are not here. */
const PART = '(?:action|answer|argument|ask|benefit|bottleneck|call to action|claim|close|closing|commitment|comparison|conclusion|consequence|context|contrast|cost|customer|date|deadline|decision|definition|delay|detail|ending|evidence|example|fact|feature|figure|finding|goal|headline|help|idea|impact|improvement|intro|introduction|issue|lesson|line|message|metaphor|next step|number|offer|opening|opportunity|outcome|owner|plan|point|price|pricing|priority|problem|proof|proposal|question|quote|reason|recommendation|request|result|risk|saving|section|sentence|setup|solution|source|statement|step|story|structure|summary|takeaway|timeline|topic|trade-?off|transition|update|value)(?:e?s)?';
const JOIN = '(?:about|after|and|as|at|before|between|but|by|for|from|in|into|it|of|on|or|so|than|that|then|they|to|we|when|where|which|while|with|without|you)';
const OBJECT = `(?:(?!${JOIN}\\b)[\\p{L}\\p{N}$€£'’-]+ ){0,5}${PART}(?![\\p{L}\\p{N}'’-])`;
const WHERE = '(?:first|last|next|early|earlier|later|sooner|up front|at the (?:start|end|beginning))';
/**
 * Free wording cannot be judged, so it is allowed only after "why" or "such as", as one plain phrase: no "how to …", and no second
 * clause (no comma, "and", "or", "then", "while", "so", "by" or "with") that could carry a second instruction about the speaking.
 */
const ABOUT = "(?:(?!(?:and|or|but|then|while|so|by|with|how)\\b)(?:\\d{1,3}(?:,\\d{3})+|[\\p{L}\\p{N}$€£'’-]+)(?: |(?=[.!]?$)))+";
const TAIL = `(?: ${WHERE}| (?:about|after|at|before|between|for|from|in|into|of|on|to|with) ${OBJECT}| (?:after|before|by) ${GERUND} (?:for |to |with )?${OBJECT}| before (?:closing|you (?:close|end|finish)))*(?:(?: (?:about|on))? why ${ABOUT}|,? such as ${ABOUT})?`;
const CLAUSE = `${VERB} (?:(?:by|on|with) )?(?:${GERUND} )?${OBJECT}${TAIL}|(?:clarify|explain|show|state) why ${ABOUT}`;
const CONTENT_ADVICE = new RegExp(`^(?:next (?:time|run|take),? |in your next (?:run|take),? |try to )?(?:${CLAUSE})(?:,? (?:and then|and|then) (?:${CLAUSE}|${OBJECT}${TAIL}))?[.!]?$`, 'iu');

/** The three measured subjects, and the act and manner of speaking, wherever they appear inside otherwise acceptable wording. */
const DELIVERY = /\b(?:fill\w*|u[mh]+s?|paus\w*|silen\w*|breath\w*|beats?|gaps?|pac(?:e|es|ed|ing)|slow\w*|fast\w*|quick\w*|speed\w*|rush\w*|tempo|rhythm|room|space|moment|calm\w*|deliberate|voice|tone|volume|loud\w*|soft\w*|energy|energetic|emphasis|confiden\w*|sp(?:eak|oke)\w*|say\w*|said|talk\w*|sound\w*|deliver\w*)\b|\b(?!(?:early|only|family|supply|daily|weekly|monthly|quarterly|yearly|july)\b)\w+ly\b/i;

/** The AI's tip as an Open Mic take may show it, or null when there is none it may show. */
export function openMicAiTip(tip: string | null | undefined): string | null {
    if (typeof tip !== 'string') return null;
    const text = tip.trim().replace(/\s+/g, ' ');
    if (!CONTENT_ADVICE.test(text) || DELIVERY.test(text)) return null;
    return /[.!]$/.test(text) ? text : `${text}.`;
}
