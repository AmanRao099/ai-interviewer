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
import type { RubricPlan } from "@/lib/ai/schemas";
import {
  draftTemplateFromJobDescription,
  saveTemplate,
  type SaveTemplateInput,
} from "@/server/actions/template";

const SENIORITY = ["INTERN", "JUNIOR", "MID", "SENIOR", "STAFF", "PRINCIPAL"] as const;

interface FormState {
  roleTitle: string;
  department: string;
  jobDescription: string;
  seniority: (typeof SENIORITY)[number];
  durationMinutes: number;
  requiredSkills: string;
  focusAreas: string;
}

/**
 * Interview Builder.
 *
 * Deliberately two-phase: generate, then review and edit. The model's plan is
 * never saved straight to the database — a rubric that nobody read is a rubric
 * nobody can defend when a candidate challenges a rejection.
 */
export function InterviewBuilder({ existing }: { existing?: SaveTemplateInput & { id: string } }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [generating, setGenerating] = useState(false);

  const [form, setForm] = useState<FormState>({
    roleTitle: existing?.roleTitle ?? "",
    department: existing?.department ?? "",
    jobDescription: existing?.jobDescription ?? "",
    seniority: (existing?.seniority as FormState["seniority"]) ?? "MID",
    durationMinutes: existing?.durationMinutes ?? 20,
    requiredSkills: existing?.requiredSkills.join(", ") ?? "",
    focusAreas: "",
  });

  const [plan, setPlan] = useState<RubricPlan | null>(
    existing
      ? {
          title: existing.title,
          greeting: existing.greeting ?? "",
          closingRemark: existing.closingRemark ?? "",
          systemPrompt: existing.systemPrompt,
          competencies: existing.competencies,
          questions: existing.questions,
        }
      : null,
  );

  const skills = () =>
    form.requiredSkills
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

  const generate = () => {
    setGenerating(true);
    void draftTemplateFromJobDescription({
      roleTitle: form.roleTitle,
      department: form.department || undefined,
      jobDescription: form.jobDescription,
      seniority: form.seniority,
      durationMinutes: form.durationMinutes,
      requiredSkills: skills(),
      focusAreas: form.focusAreas
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    })
      .then((result) => {
        if (!result.ok) {
          toast.error(result.error);
          return;
        }
        setPlan(result.data);
        toast.success(`Generated ${result.data.questions.length} questions`);
      })
      .finally(() => setGenerating(false));
  };

  const save = (status: "DRAFT" | "PUBLISHED") => {
    if (!plan) return;

    startTransition(async () => {
      const result = await saveTemplate({
        id: existing?.id,
        title: plan.title,
        roleTitle: form.roleTitle,
        department: form.department || undefined,
        jobDescription: form.jobDescription,
        seniority: form.seniority,
        durationMinutes: form.durationMinutes,
        requiredSkills: skills(),
        niceToHave: [],
        focusAreas: [],
        status,
        systemPrompt: plan.systemPrompt,
        greeting: plan.greeting,
        closingRemark: plan.closingRemark,
        voiceId: "alloy",
        language: "en-US",
        allowFollowUps: true,
        maxFollowUpsPerQ: 2,
        interruptible: true,
        recordVideo: true,
        competencies: plan.competencies,
        questions: plan.questions.map((q) => ({ ...q, required: true })),
      });

      if (!result.ok) {
        toast.error(result.error);
        return;
      }

      toast.success(status === "PUBLISHED" ? "Interview published" : "Draft saved");
      router.push("/dashboard/templates");
      router.refresh();
    });
  };

  const updateQuestion = (index: number, patch: Partial<RubricPlan["questions"][number]>) => {
    if (!plan) return;
    const questions = plan.questions.map((q, i) => (i === index ? { ...q, ...patch } : q));
    setPlan({ ...plan, questions });
  };

  const removeQuestion = (index: number) => {
    if (!plan) return;
    setPlan({
      ...plan,
      questions: plan.questions
        .filter((_, i) => i !== index)
        .map((q, i) => ({ ...q, order: i + 1 })),
    });
  };

  const skillCount = skills().length;
  const canGenerate =
    form.roleTitle.trim().length > 1 &&
    form.jobDescription.trim().length >= 80 &&
    skillCount <= 50 &&
    !generating;

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>1. Describe the role</CardTitle>
        </CardHeader>
        <CardBody className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <Label htmlFor="roleTitle">Role title</Label>
              <Input
                id="roleTitle"
                value={form.roleTitle}
                onChange={(e) => setForm({ ...form, roleTitle: e.target.value })}
                placeholder="Senior Backend Engineer"
              />
            </div>
            <div>
              <Label htmlFor="department">Department (optional)</Label>
              <Input
                id="department"
                value={form.department}
                onChange={(e) => setForm({ ...form, department: e.target.value })}
                placeholder="Platform"
              />
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <Label htmlFor="seniority">Seniority</Label>
              <Select
                id="seniority"
                value={form.seniority}
                onChange={(e) =>
                  setForm({ ...form, seniority: e.target.value as FormState["seniority"] })
                }
              >
                {SENIORITY.map((s) => (
                  <option key={s} value={s}>
                    {s.charAt(0) + s.slice(1).toLowerCase()}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="duration">Target duration (minutes)</Label>
              <Input
                id="duration"
                type="number"
                min={5}
                max={60}
                value={form.durationMinutes}
                onChange={(e) =>
                  setForm({ ...form, durationMinutes: Number(e.target.value) || 20 })
                }
              />
            </div>
          </div>

          <div>
            <Label htmlFor="skills">Required skills (comma separated)</Label>
            <Input
              id="skills"
              value={form.requiredSkills}
              onChange={(e) => setForm({ ...form, requiredSkills: e.target.value })}
              placeholder="Go, Postgres, distributed systems, incident response"
            />
            <p
              className={`mt-1 text-xs ${skillCount > 50 ? "text-rose-600" : "text-slate-500"}`}
            >
              {skillCount} of 50 skills
            </p>
          </div>

          <div>
            <Label htmlFor="jd">Job description</Label>
            <Textarea
              id="jd"
              rows={10}
              value={form.jobDescription}
              onChange={(e) => setForm({ ...form, jobDescription: e.target.value })}
              placeholder="Paste the full job description. The more specific it is, the sharper the rubric."
            />
            <p className="mt-1 text-xs text-slate-500">
              {form.jobDescription.trim().length} characters (80 minimum)
            </p>
          </div>

          <Button onClick={generate} loading={generating} disabled={!canGenerate}>
            {plan ? "Regenerate question plan" : "Generate question plan"}
          </Button>
        </CardBody>
      </Card>

      {plan && (
        <>
          <Card>
            <CardHeader>
              <CardTitle>2. Competencies</CardTitle>
            </CardHeader>
            <CardBody className="space-y-3">
              {plan.competencies.map((c, i) => (
                <div
                  key={c.key}
                  className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 px-3 py-2.5 dark:border-slate-800"
                >
                  <Input
                    className="h-8 flex-1 min-w-40"
                    value={c.label}
                    onChange={(e) => {
                      const competencies = [...plan.competencies];
                      competencies[i] = { ...c, label: e.target.value };
                      setPlan({ ...plan, competencies });
                    }}
                  />
                  <span className="text-xs text-slate-500">weight</span>
                  <Input
                    className="h-8 w-20"
                    type="number"
                    step={0.1}
                    min={0.1}
                    max={3}
                    value={c.weight}
                    onChange={(e) => {
                      const competencies = [...plan.competencies];
                      competencies[i] = { ...c, weight: Number(e.target.value) || 1 };
                      setPlan({ ...plan, competencies });
                    }}
                  />
                  <p className="w-full text-xs text-slate-500 dark:text-slate-400">
                    {c.description}
                  </p>
                </div>
              ))}
            </CardBody>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>3. Questions and scoring rubrics</CardTitle>
            </CardHeader>
            <CardBody className="space-y-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                The rubric is never spoken to the candidate. It is what the evaluator scores the
                answer against, so make it concrete.
              </p>

              {plan.questions.map((q, i) => (
                <div
                  key={i}
                  className="space-y-3 rounded-xl border border-slate-200 p-4 dark:border-slate-800"
                >
                  <div className="flex items-center gap-3">
                    <span className="text-xs font-medium tabular-nums text-slate-400">
                      Q{q.order}
                    </span>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                      {q.kind.replaceAll("_", " ").toLowerCase()}
                    </span>
                    <span className="text-xs text-slate-400">{q.timeBudgetSec}s</span>
                    <button
                      onClick={() => removeQuestion(i)}
                      className="ml-auto text-xs text-rose-600 hover:underline"
                    >
                      Remove
                    </button>
                  </div>

                  <div>
                    <Label>Question</Label>
                    <Textarea
                      rows={2}
                      value={q.prompt}
                      onChange={(e) => updateQuestion(i, { prompt: e.target.value })}
                    />
                  </div>

                  <div>
                    <Label>Expected answer (rubric — private)</Label>
                    <Textarea
                      rows={3}
                      value={q.expectedRubric}
                      onChange={(e) => updateQuestion(i, { expectedRubric: e.target.value })}
                    />
                  </div>

                  {q.followUpHints.length > 0 && (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Probes: {q.followUpHints.join(" · ")}
                    </p>
                  )}
                </div>
              ))}
            </CardBody>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>4. Interviewer persona</CardTitle>
            </CardHeader>
            <CardBody className="space-y-4">
              <div>
                <Label>Opening line</Label>
                <Textarea
                  rows={2}
                  value={plan.greeting}
                  onChange={(e) => setPlan({ ...plan, greeting: e.target.value })}
                />
                <p className="mt-1 text-xs text-slate-500">
                  Use <code>{"{{candidateName}}"}</code> to insert the candidate&apos;s first name.
                </p>
              </div>
              <div>
                <Label>System prompt</Label>
                <Textarea
                  rows={8}
                  value={plan.systemPrompt}
                  onChange={(e) => setPlan({ ...plan, systemPrompt: e.target.value })}
                  className="font-mono text-xs"
                />
              </div>
            </CardBody>
          </Card>

          <div className="flex flex-wrap gap-3">
            <Button onClick={() => save("PUBLISHED")} loading={pending}>
              Publish interview
            </Button>
            <Button variant="outline" onClick={() => save("DRAFT")} loading={pending}>
              Save as draft
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
