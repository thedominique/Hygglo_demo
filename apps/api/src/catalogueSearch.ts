import { escapeLike } from "./pgRepository.ts";

// Keep this deliberately small: connectors add noise, but content words must all match.
const connectors = new Set(["för", "till", "och", "med", "en", "ett", "att", "the", "for", "and", "with", "a", "an", "to", "of"]);
export function searchTokens(input: string): string[] {
  const all = [...new Set(input.normalize("NFC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])];
  const meaningful = all.filter((word) => !connectors.has(word));
  return meaningful.length ? meaningful : all;
}

/** One whole-word edit, keeping the first letter. No fuzzy short words or fuzzy prefixes.
 * Only letter/number tokens enter these fixed regex templates; never raw user regex.
 * 5–24 code points bounds both ambiguity and the number/size of alternatives.
 */
export function typoPattern(word: string): string | null {
  const chars = Array.from(word);
  if (chars.length < 5 || chars.length > 24 || !/^[\p{L}\p{N}]+$/u.test(word)) return null;
  const variants = new Set<string>();
  for (let i = 1; i < chars.length; i++) {
    const before = chars.slice(0, i).join(""), after = chars.slice(i + 1).join("");
    variants.add(before + after); // one extra query character
    variants.add(before + "[[:alnum:]]" + after); // one substituted character
    if (i + 1 < chars.length) variants.add(before + chars[i + 1]! + chars[i]! + chars.slice(i + 2).join(""));
  }
  for (let i = 1; i <= chars.length; i++) variants.add(chars.slice(0, i).join("") + "[[:alnum:]]" + chars.slice(i).join(""));
  return `^(${[...variants].join("|")})$`;
}

/** Parameterized SQL for the full catalogue, shared by browse and demand validation.
 * Tiers: exact phrase/tokens, word-prefix tokens, at most one typo token, then the
 * legacy literal substring. All meaningful tokens must match title/description/city
 * in the token tiers. No client-side cap, extensions, providers or dynamic identifiers.
 */
export function catalogueSearchSql(input: string, param: (value: unknown) => string): string {
  const phrase = param(`%${escapeLike(input.normalize("NFC").toLowerCase())}%`);
  const literal = ["title", "description", "city"].map((field) => `normalize(lower(l.${field}),NFC) LIKE ${phrase} ESCAPE '\\'`).join(" OR ");
  const tokens = searchTokens(input);
  if (!tokens.length) return `CASE WHEN ${literal} THEN 0 END`;
  const data = param(JSON.stringify(tokens.map((word) => ({ word, typo: typoPattern(word) }))));
  // Materialize the row's distinct words once, not once per query token. Exact and
  // prefix EXISTS short-circuit before regex work. No catalogue-to-catalogue joins.
  return `(
    WITH words AS MATERIALIZED (
      SELECT DISTINCT word FROM unnest(regexp_split_to_array(normalize(lower(concat_ws(' ',l.title,l.description,l.city)),NFC),'[^[:alnum:]]+')) AS w(word)
    ), token_matches AS MATERIALIZED (
      SELECT CASE WHEN EXISTS(SELECT 1 FROM words w WHERE w.word=t.word) THEN 1
        WHEN EXISTS(SELECT 1 FROM words w WHERE starts_with(w.word,t.word)) THEN 2
        WHEN t.typo IS NOT NULL AND EXISTS(SELECT 1 FROM words w
          WHERE char_length(w.word) BETWEEN char_length(t.word)-1 AND char_length(t.word)+1 AND w.word ~ t.typo) THEN 3 ELSE 4 END AS quality
      FROM jsonb_to_recordset(${data}::jsonb) AS t(word text,typo text)
    )
    SELECT CASE WHEN max(quality)=1 AND (${literal}) THEN 0
      WHEN max(quality)<=3 AND count(*) FILTER (WHERE quality=3)<=1 THEN max(quality)
      WHEN ${literal} THEN 4 END FROM token_matches
  )`;
}
