import assert from "node:assert/strict";
import test from "node:test";
import { inspectEngineeringValue } from "./verify-domain.mjs";

const section = (content) => `<section data-domain-evaluations>${content}</section>`;
const score = (value, id = "engineering") => `<span data-domain-value="${id}" class="figure">${value}</span>`;

test("工程指数使用详情页的本地化数字格式，整数不补 .0", () => {
  for (const locale of ["zh", "en"]) {
    for (const [raw, rendered] of [[37, "37"], [37.3, "37.3"], [37.15, "37.2"], [37.04, "37.0"], [0, "0"], [1234.56, "1,234.6"]]) {
      assert.deepEqual(inspectEngineeringValue(section(score(rendered)), raw, locale), {
        expected: rendered, actual: [rendered], ok: true,
      });
    }
  }
});

test("其他指标、区块外的数字、子串、缺失及重复工程值不能替代正确渲染", () => {
  for (const html of [
    section(score("37.0")), section(score("137")), section(score("37.3")),
    section(score("38") + score("37", "finance")), section(score("37", "finance")),
    section("") + score("37"), score("37"), section(score("—")),
    section(score("37") + score("37")), section(score("37")) + section(""),
  ]) {
    assert.equal(inspectEngineeringValue(html, 37, "zh").ok, false, html);
  }
  assert.equal(inspectEngineeringValue(section(score("—")), null, "zh").ok, false);
});
