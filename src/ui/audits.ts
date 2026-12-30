import type { Block } from "@emdash-cms/blocks";
import type { PluginContext } from "emdash/plugin";
import type { AuditJob, AuditRecord } from "../services/audit.js";
import { relatedCandidates } from "../services/audit.js";
import { storage } from "../services/context.js";
import {
  actions,
  button,
  context,
  editLink,
  form,
  header,
  pageLink,
  section,
  select,
} from "./components.js";

export function auditStatus(job: AuditJob): string {
  if (job.phase === "complete") return "Completed";
  if (job.phase === "cancelled") return "Cancelled";
  if (job.phase === "failed") return "Failed or interrupted";
  if (
    job.error ||
    (job.background &&
      job.lastProgressAt &&
      Date.now() - Date.parse(job.lastProgressAt) > 180000)
  )
    return "Failed or interrupted";
  return job.phase === "scan" ? "Scanning content" : "Assessing findings";
}
export function auditBlocks(job: AuditJob): Block[] {
  const active = job.phase === "scan" || job.phase === "assess";
  const status = auditStatus(job),
    n = job.counts;
  return [
    header("Site SEO review"),
    section(status),
    context(
      `Started ${job.createdAt}. ${job.processed} entries scanned · ${job.assessed} assessed. Audits review published content; unpublished editor revisions are excluded.`,
    ),
    section(
      `Site checklist average${job.incompleteAnalyses ? " (partial)" : ""}: ${job.phase === "complete" && job.scored ? `${Math.round(job.scoreTotal / job.scored)}/100` : job.phase === "complete" ? "Not scored" : "Available after completion"}`,
    ),
    context(`Entries requiring attention: ${job.attention ?? "Not recorded"}`),
    {
      type: "columns",
      columns: [
        [
          section("Search metadata"),
          context(
            `Missing explicit titles: ${n.missingTitle} · descriptions: ${n.missingDescription}`,
          ),
          context(
            `Duplicate titles: ${n.duplicateTitle} · descriptions: ${n.duplicateDescription}`,
          ),
          context(`Noindex entries: ${n.noIndex}`),
        ],
        [
          section("Internal linking"),
          context(
            `Entries without internal links among assessed bodies: ${n.lowLinks}`,
          ),
          context(
            job.linkCoverageIncomplete
              ? "Incoming links and potentially orphaned content: not assessed because coverage is incomplete."
              : `Potentially orphaned: ${n.orphan}`,
          ),
          context(
            "Potentially orphaned means no incoming links from analyzed content bodies. Navigation, external links and content outside this audit are not included.",
          ),
        ],
      ],
    },
    context(
      `${job.incompleteAnalyses ?? 0} entries have partial analysis. ${job.phase === "complete" ? "Audit completed. Results reflect the published content analyzed at the time of this review." : job.phase === "cancelled" ? "Audit cancelled. Results cover only the content assessed before cancellation." : status === "Failed or interrupted" ? "Audit interrupted. Results are incomplete; resume to finish assessment." : "Results are preliminary until the audit finishes."} Missing metadata counts concern explicit overrides; themes may provide fallbacks. Scores do not predict rankings.`,
    ),
    ...(active
      ? [
          context(
            job.background
              ? "Background processing is scheduled. You may close this page. Refresh status to see progress; your host must run EmDash scheduled tasks."
              : "Automatic background execution is unavailable. Use Resume audit to process a bounded batch, or ask your host to enable EmDash scheduled tasks.",
          ),
        ]
      : []),
    ...(status === "Failed or interrupted"
      ? [
          {
            type: "banner" as const,
            variant: "alert" as const,
            title: "Audit needs attention",
            description:
              job.phase === "failed"
                ? "Repeated attempts failed. Progress is preserved; resolve the issue and choose Resume audit."
                : job.error
                  ? "A batch was interrupted. Progress is preserved and automatic retries are spaced out. You can resume explicitly."
                  : "No recent progress was reported. Check that the host scheduler is running, then resume the audit.",
          },
        ]
      : []),
    actions(
      button("audit-status", "Refresh status", job.id),
      button("audit-results", "View audit results", job.id),
      ...((active && (!job.background || status === "Failed or interrupted")) ||
      job.phase === "failed"
        ? [button("audit-resume", "Resume audit", job.id)]
        : []),
      ...(active
        ? [
            button(
              "audit-cancel",
              "Cancel audit",
              job.id,
              "Stop this audit? Existing findings will be retained. You can start a new review later.",
            ),
          ]
        : []),
    ),
    {
      type: "accordion",
      label: "Advanced details",
      blocks: [
        context(
          `Audit reference: ${job.id} · scoring model ${job.modelVersion ?? 1}`,
        ),
        ...(job.error || job.schedulingError
          ? [context(`Diagnostic: ${job.error || job.schedulingError}`)]
          : []),
      ],
    },
  ];
}
const summary = (r: AuditRecord) => {
  const fix = r.analysis.checks.filter((c) => c.status === "problem").length;
  const review =
    r.analysis.checks.filter((c) => c.status === "improve").length +
    r.issues.length;
  return { fix, review, unavailable: r.analysis.assessment?.unavailable ?? 0 };
};
export function findingBlocks(r: AuditRecord): Block[] {
  const s = summary(r);
  return [
    context(
      `${s.fix} Fix · ${s.review} Review · ${s.unavailable} unavailable. ${r.analysis.score ?? "Not scored"}${r.analysis.score === null ? "" : "/100"}${s.unavailable ? " (partial analysis)" : ""}`,
    ),
    actions(
      editLink(r.collection, r.contentId, r.locale),
      button(
        "related",
        "Internal link suggestions",
        `${r.job}:${r.collection}:${r.contentId}`,
      ),
    ),
    {
      type: "table",
      page_action_id: "finding-checks",
      columns: [
        { key: "status", label: "Status", format: "badge" },
        { key: "message", label: "Finding" },
      ],
      rows: [
        ...r.issues.map((message) => ({ status: "Review", message })),
        ...r.analysis.checks
          .filter((c) => c.status !== "good")
          .map((c) => ({
            status:
              c.status === "problem"
                ? "Fix"
                : c.status === "improve"
                  ? "Review"
                  : "N/A",
            message: c.message,
          })),
      ],
      empty_text:
        "No findings in the available checks. Human review is still needed.",
    },
    context(
      `Incoming body links: ${r.incoming ?? "Not assessed"}. Potentially orphaned only concerns bodies within this audit, not navigation or external links.`,
    ),
    {
      type: "accordion",
      label: "Advanced details",
      blocks: [
        context(`Entry ID: ${r.contentId}`),
        context(r.url || "Public URL not available"),
      ],
    },
  ];
}
function average(job: AuditJob) {
  return job.phase === "complete" && job.scored
    ? Math.round(job.scoreTotal / job.scored)
    : null;
}
function recommendation(r: AuditRecord): string {
  const fix = r.analysis.checks.find((c) => c.status === "problem");
  return (
    fix?.message ??
    r.issues[0] ??
    r.analysis.checks.find((c) => c.status === "improve")?.message ??
    "No action flagged"
  );
}
function indexed(job: AuditJob) {
  return job.phase === "complete" && job.missingAltEntries !== undefined;
}
export async function reviewDashboard(
  ctx: PluginContext,
  job: AuditJob,
): Promise<Block[]> {
  const blocks = auditBlocks(job);
  if (job.phase !== "complete") return blocks;
  const score = average(job);
  const recent = await storage<AuditJob>(ctx, "jobs").query({
    where: { createdAt: { lt: job.createdAt } },
    orderBy: { createdAt: "desc" },
    limit: 10,
  });
  const previous = recent.items
    .map((x) => x.data)
    .find(
      (j) =>
        j.phase === "complete" &&
        j.modelVersion === job.modelVersion &&
        !j.incompleteAnalyses &&
        average(j) !== null &&
        JSON.stringify(j.settings) === JSON.stringify(job.settings) &&
        JSON.stringify(j.collections) === JSON.stringify(job.collections),
    );
  const baseline = previous ? average(previous) : null;
  const compare =
    score !== null && baseline !== null && !job.incompleteAnalyses;
  const top: Block[] = [
    {
      type: "stats",
      items: [
        {
          label: "Average score",
          value: score === null ? "N/A" : `${score}/100`,
          description: job.incompleteAnalyses
            ? "Partial coverage"
            : compare
              ? (score - baseline > 0 ? "+" : "") +
                (score - baseline) +
                " points vs " +
                previous?.createdAt.slice(0, 10)
              : "Published content",
        },
        { label: "Entries reviewed", value: job.assessed },
        { label: "Need attention", value: job.attention ?? "N/A" },
        {
          label: "Missing alt text",
          value: job.missingAltImages ?? "N/A",
          description: "Observed images",
        },
      ],
    },
  ];
  if (compare && previous)
    top.push(
      context(
        "Compared with " +
          previous.createdAt +
          " (" +
          previous.scored +
          " scored entries). The set of pages may differ.",
      ),
    );
  if (indexed(job)) {
    const page = await storage<AuditRecord>(ctx, "reports").query({
      where: { job: job.id, attention: true },
      orderBy: { priority: "asc" },
      limit: 5,
    });
    if (page.items.length)
      top.push(
        header("Recommended fixes"),
        context(
          "Fixes first, then reviews. Lower scores come first in each group.",
        ),
        {
          type: "table",
          page_action_id: "recommended",
          columns: [
            { key: "title", label: "Entry" },
            { key: "next", label: "Next action" },
            { key: "edit", label: "Editor", format: "element" },
          ],
          rows: page.items.map(({ data: r }) => ({
            title: r.title,
            next: recommendation(r),
            edit: editLink(r.collection, r.contentId, r.locale),
          })),
        },
      );
    top.push(
      actions(
        button(
          "audit-alt",
          `Review missing alt text (${job.missingAltEntries} entries)`,
          job.id,
        ),
        button("reports-csv", "Export audit CSV", { id: job.id }),
      ),
    );
  } else
    top.push(
      context(
        "Start a new review to enable site-wide filters, recommendations and image counts.",
      ),
    );
  blocks.splice(2, 0, ...top);
  return blocks;
}

function csvCell(value: unknown) {
  const text = String(value ?? "").replace(/[\x00-\x1f]/g, " ");
  return (
    '"' +
    (/^[\s\uFEFF]*[=+@\-＝＋＠－]/u.test(text) ? "'" : "") +
    text.replaceAll('"', '""') +
    '"'
  );
}
export function csvReport(records: AuditRecord[], includeHeader = true) {
  const lines = includeHeader
    ? [
        "Title,URL,Collection,Locale,Score,Fix,Review,Unavailable,Missing alt,Next action",
      ]
    : [];
  for (const r of records) {
    const s = summary(r);
    lines.push(
      [
        r.title,
        r.url,
        r.collection,
        r.locale,
        r.analysis.score,
        s.fix,
        s.review,
        s.unavailable,
        r.analysis.missingAlt,
        recommendation(r),
      ]
        .map(csvCell)
        .join(","),
    );
  }
  return lines.join("\r\n");
}
export async function reportsView(
  ctx: PluginContext,
  id: string,
  cursor?: string,
  filter = "all",
  sort = "lowest-score",
  csv = false,
): Promise<Block[]> {
  const job = await storage<AuditJob>(ctx, "jobs").get(id);
  if (!job) throw new Error("Audit not found");
  const global = indexed(job);
  if (!global && (filter !== "all" || csv))
    throw new Error("Complete a new review to use global filters or CSV.");
  const where = {
    job: id,
    ...(filter === "needs-attention"
      ? { attention: true }
      : filter === "unavailable"
        ? { partial: true }
        : filter === "missing-alt"
          ? { altGap: true }
          : {}),
  };
  const key =
    sort === "title"
      ? "sortTitle"
      : sort === "priority"
        ? "priority"
        : "sortScore";
  const page = await storage<AuditRecord>(ctx, "reports").query({
    where,
    ...(global ? { orderBy: { [key]: "asc" as const } } : {}),
    limit: csv ? 25 : 10,
    cursor,
  });
  const rows = page.items;
  if (csv)
    return [
      header("Audit CSV"),
      context(
        "Copy this batch to a UTF-8 .csv file. Append later batches on a new line. Only the first batch includes headings. Formula-like values are prefixed with an apostrophe.",
      ),
      {
        type: "code",
        code: csvReport(
          rows.map((x) => x.data),
          !cursor,
        ),
      },
      actions(
        ...(page.hasMore
          ? [
              button("reports-csv", "Next CSV batch", {
                id,
                filter,
                sort,
                cursor: page.cursor,
              }),
            ]
          : []),
        button("audit-results", "Back to audit results", id),
      ),
    ];
  if (
    !cursor &&
    filter === "all" &&
    !page.hasMore &&
    page.items.length === 1 &&
    page.items[0]
  ) {
    const record = page.items[0].data;
    return [
      header("SEO audit results"),
      actions(button("audit-status", "Back to audit", id)),
      section(auditStatus(job)),
      section(record.title),
      ...findingBlocks(record),
    ];
  }
  return [
    header("SEO audit results"),
    actions(button("audit-status", "Back to audit", id)),
    section(auditStatus(job)),
    context(
      `${job.processed} entries scanned · ${job.assessed} assessed. ${job.phase === "complete" ? "Completed audit snapshot." : "Partial findings; this audit has not completed."}`,
    ),
    ...(global
      ? [
          {
            ...form(`reports-filter:${id}`, "Apply filters", [
              select(
                "filter",
                "Show across this review",
                ["all", "needs-attention", "unavailable", "missing-alt"],
                filter,
              ),
              select(
                "sort",
                "Order results",
                ["lowest-score", "title", "priority"],
                sort,
              ),
            ]),
            block_id: `reports-page:${JSON.stringify({ id, filter, sort })}`,
          },
          actions(
            button("reports-csv", "Export matching CSV", { id, filter, sort }),
          ),
          context(
            filter === "missing-alt"
              ? "Images without alt text in inspected content. Explicitly decorative images are excluded."
              : "Filters and ordering cover this entire review. Applying options starts on page one.",
          ),
        ]
      : [
          context(
            "Showing stored entries in scan order. Finish a new review for indexed reporting.",
          ),
        ]),
    {
      type: "table",
      page_action_id: "findings-page",
      columns: [
        { key: "title", label: "Article" },
        { key: "score", label: "SEO score" },
        { key: "attention", label: "Findings" },
        { key: "images", label: "Missing alt" },
        { key: "edit", label: "Editor", format: "element" },
        { key: "open", label: "Details", format: "element" },
      ],
      rows: rows.map(({ id: recordId, data: r }) => ({
        title: r.title,
        score:
          r.analysis.score === null
            ? "Not scored"
            : `${r.analysis.score}/100${summary(r).unavailable ? " · partial" : ""}`,
        attention: `${summary(r).fix} Fix · ${summary(r).review} Review · ${summary(r).unavailable} unavailable`,
        images: r.analysis.missingAlt,
        edit: editLink(r.collection, r.contentId, r.locale),
        open: button("audit-entry", "View findings", recordId),
      })),
      empty_text: job.processed
        ? "No matching entries. Try another filter."
        : "No published entries have been analyzed. Check collection settings or refresh audit progress.",
    },
    ...(page.hasMore
      ? [
          actions(
            button("reports-next", "Next results", {
              id,
              cursor: page.cursor,
              filter,
              sort,
            }),
          ),
        ]
      : []),
  ];
}
export async function suggestionsView(
  ctx: PluginContext,
  recordId: string,
  cursor?: string,
): Promise<Block[]> {
  const source = await storage<AuditRecord>(ctx, "reports").get(recordId);
  if (!source) throw new Error("Audit record not found");
  const page = await storage<AuditRecord>(ctx, "reports").query({
    where: { job: source.job },
    limit: 100,
    cursor,
  });
  const related = relatedCandidates(
    source,
    page.items.map((x) => x.data),
  );
  const alreadyLinked =
    relatedCandidates(
      { ...source, analysis: { ...source.analysis, internal: [] } },
      page.items
        .map((x) => x.data)
        .filter((r) => source.analysis.internal.includes(r.url)),
    ).length > 0;
  const sole =
    !cursor &&
    !page.hasMore &&
    page.items.filter(
      ({ data: r }) => r.url && !r.noIndex && r.locale === source.locale,
    ).length <= 1;
  return [
    header("Internal link suggestions"),
    section(source.title),
    actions(button("audit-results", "Back to audit results", source.job)),
    context(
      "Suggestions use title and focus-keyphrase overlap among up to 100 audit entries on this candidate page. These are not globally ranked recommendations. No links are inserted automatically. Review relevance before editing.",
    ),
    ...related.flatMap(({ entry: r }) => [
      section(`${r.title}${r.cornerstone ? " · Cornerstone" : ""}`),
      context(r.url),
      context(
        "Shares words in the title or focus keyphrases with this article.",
      ),
      actions(editLink(r.collection, r.contentId, r.locale)),
    ]),
    ...(!related.length
      ? [
          {
            type: "empty" as const,
            title: "No link suggestions yet",
            description: sole
              ? "This audit contains at most one eligible published article in this language. Add other relevant published pages and run a new audit before requesting suggestions."
              : alreadyLinked
                ? "Relevant candidates on this page are already linked from this article. Search the next candidate page if available."
                : "No sufficiently relevant candidates were found on this candidate page. Try the next page if available; QuixSEO will not suggest unrelated content just to fill the list.",
          },
        ]
      : []),
    ...(page.hasMore
      ? [
          actions(
            button("related-next", "Search next 100 candidates", {
              id: recordId,
              cursor: page.cursor,
            }),
          ),
        ]
      : []),
  ];
}
export async function auditHistory(
  ctx: PluginContext,
  cursor?: string,
): Promise<Block[]> {
  const page = await storage<AuditJob>(ctx, "jobs").query({
    limit: 10,
    cursor,
    orderBy: { createdAt: "desc" },
  });
  return [
    header("Previous site reviews"),
    actions(pageLink("/dashboard", "Back to overview")),
    {
      type: "table",
      page_action_id: "audits",
      columns: [
        { key: "date", label: "Started" },
        { key: "status", label: "Status" },
        { key: "entries", label: "Entries scanned" },
        { key: "average", label: "Average score" },
        { key: "attention", label: "Need attention" },
        { key: "open", label: "Results", format: "element" },
      ],
      rows: page.items.map(({ data: j }) => ({
        date: j.createdAt,
        status: auditStatus(j),
        entries: j.processed,
        average:
          average(j) === null
            ? "N/A"
            : `${average(j)}/100${j.incompleteAnalyses ? " (partial)" : ""}`,
        attention: j.attention ?? "N/A",
        open: button("audit-results", "View audit results", j.id),
      })),
      empty_text: "No previous audits",
    },
    ...(page.hasMore
      ? [actions(button("audits-next", "Older audits", page.cursor))]
      : []),
  ];
}
