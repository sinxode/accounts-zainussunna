/**
 * Smart Student Name Normalization & Phonetic Matching
 * Designed for South Indian / Islamic naming variations commonly found in ZLS
 * (e.g., Muhammed / Muhammad / Mohamed / Mohd, Fathima / Fatima, Abdul / Abd, etc.).
 *
 * CRITICAL SAFETY RULE:
 * Fuzzy / phonetic matches are ONLY for candidate discovery.
 * Any write operation MUST require an unambiguous exact student UUID.
 */

export interface StudentCandidate {
  id: string;
  name: string;
  enrolment_no?: string | null;
  status?: string;
  current_balance?: number;
}

export interface RankedStudentMatch extends StudentCandidate {
  matchReason: 'exact_id' | 'exact_enrolment' | 'exact_name' | 'case_insensitive' | 'normalized' | 'phonetic' | 'prefix_or_substring';
  confidence: number;
}

const NAME_REPLACEMENTS: Array<[RegExp, string]> = [
  [/\b(muhammed|muhammad|mohammed|mohammad|mohamed|mohd|md|muhd|mhd)\b/g, 'muhammad'],
  [/\b(fathima|fatima|faathima|fathimah)\b/g, 'fatima'],
  [/\b(ayisha|aisha|ayesha|aaisha|aishah)\b/g, 'aisha'],
  [/\b(abdul|abd|abdhul)\b/g, 'abdul'],
  [/\b(rahman|rahmaan|rehman)\b/g, 'rahman'],
  [/\b(rahim|raheem)\b/g, 'rahim'],
  [/\b(ahammed|ahmed|ahmad)\b/g, 'ahmad'],
  [/\b(sayyid|sayed|syed|said)\b/g, 'syed'],
  [/\b(husain|hussain|hussein)\b/g, 'hussain'],
  [/\b(hasan|hassan)\b/g, 'hassan'],
  [/\b(salman|salmaan)\b/g, 'salman'],
  [/\b(shuhaib|shoaib|shuaib)\b/g, 'shuhaib'],
  [/\b(rashid|rasheed)\b/g, 'rashid'],
  [/\b(shaheer|shahir)\b/g, 'shahir'],
  [/\b(habeeb|habib)\b/g, 'habib'],
  [/\b(rafeek|rafeeq|rafiq|rafik)\b/g, 'rafiq'],
  [/\b(shameem|shamim)\b/g, 'shamim'],
  [/\b(afeef|afif)\b/g, 'afif'],
  [/\b(nihad|nihadh)\b/g, 'nihad'],
  [/\b(sinan|sinaan)\b/g, 'sinan'],
  [/\b(ramdash|ramdhas|ramdas)\b/g, 'ramdas'],
];

export function normalizeName(raw: string): string {
  let s = raw
    .toLowerCase()
    .trim()
    .replace(/[._\-,]+/g, ' ')
    .replace(/\s+/g, ' ');

  for (const [pattern, canonical] of NAME_REPLACEMENTS) {
    s = s.replace(pattern, canonical);
  }
  return s.trim();
}

/**
 * Lightweight phonetic key tailored to Arabic/Malayalam transliterations.
 */
export function phoneticKey(raw: string): string {
  return normalizeName(raw)
    .replace(/ph/g, 'f')
    .replace(/dh/g, 'd')
    .replace(/th/g, 't')
    .replace(/sh/g, 's')
    .replace(/kh/g, 'k')
    .replace(/gh/g, 'g')
    .replace(/ee/g, 'i')
    .replace(/oo/g, 'u')
    .replace(/aa/g, 'a')
    .replace(/([a-z])\1+/g, '$1')
    .replace(/[aeiou]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp: number[] = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  return dp[n];
}

export function rankStudentMatches(
  query: string,
  candidates: StudentCandidate[],
  limit = 10
): RankedStudentMatch[] {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const qLower = trimmed.toLowerCase();
  const qNorm = normalizeName(trimmed);
  const qPhon = phoneticKey(trimmed);

  const scored: RankedStudentMatch[] = [];

  for (const s of candidates) {
    if (s.id.toLowerCase() === qLower) {
      scored.push({ ...s, matchReason: 'exact_id', confidence: 1.0 });
      continue;
    }
    if (s.enrolment_no && s.enrolment_no.trim().toLowerCase() === qLower) {
      scored.push({ ...s, matchReason: 'exact_enrolment', confidence: 0.99 });
      continue;
    }
    if (s.name === trimmed) {
      scored.push({ ...s, matchReason: 'exact_name', confidence: 0.98 });
      continue;
    }
    if (s.name.toLowerCase() === qLower) {
      scored.push({ ...s, matchReason: 'case_insensitive', confidence: 0.95 });
      continue;
    }

    const sNorm = normalizeName(s.name);
    if (sNorm === qNorm) {
      scored.push({ ...s, matchReason: 'normalized', confidence: 0.92 });
      continue;
    }

    const sPhon = phoneticKey(s.name);
    if (qPhon.length >= 2 && sPhon === qPhon) {
      scored.push({ ...s, matchReason: 'phonetic', confidence: 0.85 });
      continue;
    }

    if (
      sNorm.includes(qNorm) ||
      s.name.toLowerCase().includes(qLower) ||
      (s.enrolment_no && s.enrolment_no.toLowerCase().includes(qLower))
    ) {
      const starts = sNorm.startsWith(qNorm) || s.name.toLowerCase().startsWith(qLower);
      scored.push({ ...s, matchReason: 'prefix_or_substring', confidence: starts ? 0.82 : 0.72 });
      continue;
    }

    const dist = levenshtein(qNorm, sNorm);
    const maxLen = Math.max(qNorm.length, sNorm.length, 1);
    const sim = 1 - dist / maxLen;
    if (sim >= 0.62) {
      scored.push({ ...s, matchReason: 'phonetic', confidence: Number((sim * 0.8).toFixed(2)) });
    }
  }

  return scored
    .sort((a, b) => b.confidence - a.confidence || a.name.localeCompare(b.name))
    .slice(0, limit);
}
