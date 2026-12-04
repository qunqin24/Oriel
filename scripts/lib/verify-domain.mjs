import { METRICS } from "../../src/lib/metrics.ts";

export function inspectEngineeringValue(html, value, locale) {
  const expected = METRICS.engineering.format(value, locale);
  const sections = [...html.matchAll(/<section\b[^>]*\sdata-domain-evaluations(?:="")?(?=\s|>)[^>]*>[\s\S]*?<\/section>/g)];
  const actual = sections.flatMap(([section]) =>
    [...section.matchAll(/<span\b[^>]*\sdata-domain-value="engineering"(?=\s|>)[^>]*>([^<]*)<\/span>/g)]
      .map((match) => match[1].trim())
  );
  return {
    expected,
    actual,
    ok: Number.isFinite(value) && sections.length === 1 && actual.length === 1 && actual[0] === expected,
  };
}
