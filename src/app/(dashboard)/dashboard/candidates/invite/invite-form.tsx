"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  Button,
  Card,
  CardBody,
  CardHeader,
  CardTitle,
  Input,
  Label,
  Select,
  Textarea,
} from "@/components/ui";
import { createInvites, type InviteResult } from "@/server/actions/session";

interface TemplateOption {
  id: string;
  title: string;
  roleTitle: string;
  durationMinutes: number;
  questionCount: number;
}

interface Row {
  name: string;
  email: string;
}

/**
 * Single or bulk invite. Bulk accepts pasted `Name, email` lines because that's
 * what comes out of an ATS export, and asking a recruiter to add twenty rows by
 * hand is how a tool stops getting used.
 */
export function InviteForm({
  templates,
  defaultTemplateId,
}: {
  templates: TemplateOption[];
  defaultTemplateId?: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  const [templateId, setTemplateId] = useState(defaultTemplateId ?? templates[0]?.id ?? "");
  const [mode, setMode] = useState<"single" | "bulk">("single");
  const [sendEmail, setSendEmail] = useState(true);
  const [rows, setRows] = useState<Row[]>([{ name: "", email: "" }]);
  const [bulkText, setBulkText] = useState("");
  const [results, setResults] = useState<InviteResult[] | null>(null);

  const parseBulk = (): Row[] =>
    bulkText
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        // Accept "Name, email", "Name <email>", or a bare email.
        const angle = line.match(/^(.*?)\s*<([^>]+)>$/);
        if (angle) return { name: angle[1]!.trim(), email: angle[2]!.trim() };

        const parts = line.split(/[,;\t]/).map((p) => p.trim());
        if (parts.length >= 2) return { name: parts[0]!, email: parts[1]! };

        const email = parts[0] ?? "";
        return { name: email.split("@")[0] ?? email, email };
      })
      .filter((r) => r.email.includes("@"));

  const submit = () => {
    const candidates = mode === "bulk" ? parseBulk() : rows.filter((r) => r.name && r.email);

    if (candidates.length === 0) {
      toast.error("Add at least one candidate with a name and email");
      return;
    }
    if (!templateId) {
      toast.error("Pick an interview");
      return;
    }

    startTransition(async () => {
      const result = await createInvites({ templateId, candidates, sendEmail });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }

      setResults(result.data);
      const failures = result.data.filter((r) => r.emailError).length;
      toast[failures > 0 ? "warning" : "success"](
        failures > 0
          ? `${result.data.length - failures} of ${result.data.length} invites created`
          : `${result.data.length} invite${result.data.length === 1 ? "" : "s"} created; emails queued`,
      );
      router.refresh();
    });
  };

  const selected = templates.find((t) => t.id === templateId);

  if (results) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Invites created</CardTitle>
        </CardHeader>
        <CardBody className="space-y-4">
          <ul className="divide-y divide-slate-200 dark:divide-slate-800">
            {results.map((r) => (
              <li key={r.candidateEmail} className="flex flex-wrap items-center gap-3 py-3">
                <span className="min-w-0 flex-1 truncate text-sm">{r.candidateEmail}</span>
                {r.url ? (
                  <>
                    <span
                      className={`text-xs ${r.emailed ? "text-emerald-600" : "text-amber-600"}`}
                    >
                      {r.emailed ? "Emailed" : r.emailQueued ? "Email queued" : "Link only"}
                    </span>
                    <button
                      onClick={() => {
                        void navigator.clipboard.writeText(r.url);
                        toast.success("Copied");
                      }}
                      className="text-xs text-brand-600 hover:underline"
                    >
                      Copy link
                    </button>
                  </>
                ) : (
                  <span className="text-xs text-rose-600">{r.emailError}</span>
                )}
              </li>
            ))}
          </ul>

          {results.some((r) => r.emailError && r.url) && (
            <p className="rounded-lg bg-amber-50 px-4 py-3 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-300">
              Some emails did not send, but the links are valid — copy and share them directly.
            </p>
          )}

          <div className="flex gap-2">
            <Button onClick={() => router.push("/dashboard/candidates")}>Go to candidates</Button>
            <Button
              variant="outline"
              onClick={() => {
                setResults(null);
                setRows([{ name: "", email: "" }]);
                setBulkText("");
              }}
            >
              Invite more
            </Button>
          </div>
        </CardBody>
      </Card>
    );
  }

  return (
    <Card>
      <CardBody className="space-y-5">
        <div>
          <Label htmlFor="template">Interview</Label>
          <Select
            id="template"
            value={templateId}
            onChange={(e) => setTemplateId(e.target.value)}
          >
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title} — {t.roleTitle}
              </option>
            ))}
          </Select>
          {selected && (
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {selected.questionCount} questions · {selected.durationMinutes} minutes
            </p>
          )}
        </div>

        <div className="flex gap-2">
          {(["single", "bulk"] as const).map((m) => (
            <button
              key={m}
              onClick={() => setMode(m)}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                mode === m
                  ? "bg-slate-900 text-white dark:bg-white dark:text-slate-900"
                  : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
              }`}
            >
              {m === "single" ? "One at a time" : "Paste a list"}
            </button>
          ))}
        </div>

        {mode === "single" ? (
          <div className="space-y-3">
            {rows.map((row, i) => (
              <div key={i} className="flex gap-2">
                <Input
                  placeholder="Full name"
                  value={row.name}
                  onChange={(e) => {
                    const next = [...rows];
                    next[i] = { ...row, name: e.target.value };
                    setRows(next);
                  }}
                />
                <Input
                  type="email"
                  placeholder="email@example.com"
                  value={row.email}
                  onChange={(e) => {
                    const next = [...rows];
                    next[i] = { ...row, email: e.target.value };
                    setRows(next);
                  }}
                />
                {rows.length > 1 && (
                  <button
                    onClick={() => setRows(rows.filter((_, j) => j !== i))}
                    className="px-2 text-sm text-slate-400 hover:text-rose-600"
                    aria-label="Remove"
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setRows([...rows, { name: "", email: "" }])}
            >
              + Add another
            </Button>
          </div>
        ) : (
          <div>
            <Label htmlFor="bulk">One candidate per line</Label>
            <Textarea
              id="bulk"
              rows={8}
              value={bulkText}
              onChange={(e) => setBulkText(e.target.value)}
              placeholder={"Ada Lovelace, ada@example.com\nAlan Turing <alan@example.com>\ngrace@example.com"}
              className="font-mono text-xs"
            />
            <p className="mt-1 text-xs text-slate-500">
              {parseBulk().length} candidate{parseBulk().length === 1 ? "" : "s"} detected
            </p>
          </div>
        )}

        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={sendEmail}
            onChange={(e) => setSendEmail(e.target.checked)}
          />
          Email the invite link to each candidate
        </label>

        <Button onClick={submit} loading={pending} disabled={templates.length === 0}>
          Create invites
        </Button>
      </CardBody>
    </Card>
  );
}
