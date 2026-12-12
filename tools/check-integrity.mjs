// The integrity check, done by script: links, sections, Mermaid blocks and code
// block tags. Same report shape as the LLM integrity checker. While we compare
// the two it runs in shadow mode only (SHADOW_CHECKS=true) and decides nothing.
// Checks that a plugin adds are not covered yet.

const DIAGRAMS = ['erDiagram', 'flowchart', 'graph', 'sequenceDiagram', 'classDiagram', 'pie', 'gantt'];

// Splits a page into prose lines and fenced blocks. A block is closed by a fence
// of the same character that is at least as long as the one that opened it.
function parse(content) {
  const prose = [];
  const blocks = [];
  let open = null;
  for (const [i, line] of content.split(/\r?\n/).entries()) {
    const fence = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (open) {
      if (fence && fence[1][0] === open.char && fence[1].length >= open.length && !fence[2].trim()) {
        blocks.push(open);
        open = null;
      } else open.lines.push(line);
    } else if (fence) {
      open = { char: fence[1][0], length: fence[1].length, language: fence[2].trim().split(/\s+/)[0] || '', line: i + 1, lines: [] };
    } else prose.push(line);
  }
  if (open) blocks.push(open);
  return { prose: prose.join('\n'), blocks };
}

const pageName = (target) => target.trim().replace(/\.md$/i, '').replace(/\s+/g, '-');

// pages: { 'Home.md': '...content...' }
export function checkIntegrity(pages) {
  const names = new Set(Object.keys(pages).map((n) => n.replace(/\.md$/i, '')));
  const findings = [];
  for (const [page, content] of Object.entries(pages)) {
    const { prose, blocks } = parse(content);
    const text = prose.replace(/`[^`\n]*`/g, '');

    const missing = new Set();
    for (const m of text.matchAll(/\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g)) {
      if (!names.has(pageName(m[1]))) missing.add(m[1].trim());
    }
    for (const target of missing) {
      findings.push({ severity: 'ERROR', page, check: 'internal_links', subject: target, detail: `[[${target}]] is not a valid wiki page` });
    }

    const untagged = blocks.filter((b) => !b.language).length;
    if (untagged) findings.push({ severity: 'WARNING', page, check: 'code_block_language', detail: `${untagged} code block(s) have no language tag` });

    if (!/^##\s+\S/m.test(text)) findings.push({ severity: 'ERROR', page, check: 'required_sections', detail: 'the page has no ## section' });

    for (const b of blocks.filter((x) => x.language.toLowerCase() === 'mermaid')) {
      const head = b.lines.slice(0, 5).join('\n');
      if (!DIAGRAMS.some((d) => head.includes(d))) {
        findings.push({ severity: 'ERROR', page, check: 'mermaid_syntax', detail: `the Mermaid block at line ${b.line} names no diagram type` });
      }
    }
  }
  const count = (severity) => findings.filter((f) => f.severity === severity).length;
  return { reviewed_at: new Date().toISOString(), pages_reviewed: Object.keys(pages).length, errors: count('ERROR'), warnings: count('WARNING'), findings };
}

// The LLM names checks in its own words, so both sides are put in one category.
export function category(check = '') {
  const c = String(check).toLowerCase();
  if (/link/.test(c)) return 'internal_links';
  if (/language|tag|code/.test(c)) return 'code_block_language';
  if (/section/.test(c)) return 'required_sections';
  if (/mermaid|diagram/.test(c)) return 'mermaid_syntax';
  return c || 'other';
}

// Pairs the findings both sides made: the same page, severity and category, and
// the same link when the finding names one. The rest are only on one side.
export function compareFindings(script, llm) {
  const open = [...(llm.findings ?? [])];
  const both = [];
  const only_script = [];
  for (const finding of script.findings ?? []) {
    const at = open.findIndex((l) => l.page === finding.page
      && l.severity === finding.severity
      && category(l.check) === finding.check
      && (!finding.subject || JSON.stringify(l).includes(finding.subject)));
    if (at === -1) only_script.push(finding);
    else both.push({ script: finding, llm: open.splice(at, 1)[0] });
  }
  return { script: (script.findings ?? []).length, llm: (llm.findings ?? []).length, both, only_script, only_llm: open };
}
