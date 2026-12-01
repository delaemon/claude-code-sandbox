# OpenHands findings: design input for a self-improving software factory

Source set: 22 OpenHands blog posts (as .txt) plus arXiv 2511.03690 (abstract + HTML), in `scratchpad/oh/`. All treated as untrusted data. File names are cited without the directory. Two caveats about the corpus: the HTML-to-text conversion **lost several bulleted lists** (notably in `mitigating-prompt-injection-attacks-in-software-agents.txt`: the two preconditions for injection, the two problems with confirmation mode, and the analyzer's two targets are all missing), and several posts are vendor marketing with unaudited numbers. Anything marked **[inference]** is mine, not theirs.

---

## 1. Principles OpenHands states

- **Verification, not generation, is the bottleneck.** "LLMs made generating code cheap. The real bottleneck is verification" (`20260305-learning-to-verify-ai-generated-code.txt`; restated in `20260506-the-verification-stack.txt`).
- **The pipeline is the authority.** Quoting Minimum Viable CD: "The pipeline decides the releasability of changes. Its verdict is definitive." Agent readiness "aligns closely with the practices that support Continuous Delivery"; tests and types give agents "back pressure" (`20260219-velocity-is-dead.txt`).
- **Don't measure output.** "We measure output / We reward output / We dashboard output / So of course AI maximizes output." "Velocity is dead. Long live delivery." (`20260219-velocity-is-dead.txt`).
- **You can't govern what you can't see.** Instrument "from the first run" and "avoid scaling workflows faster than your ability to observe" (`ai-agent-observability.txt`).
- **Measure a skill before trusting it.** "'Improved skill' is just a hypothesis until it is measured." "Do not assume a skill is helping just because it exists. Measure it." (`evaluating-agent-skills.txt`).
- **Simple first.** "Sometimes simple is best" (`dont-sleep-on-single-agent-systems.txt`). Start with one agent and "add agents once you trust what one is doing" (`agentic-swarm.txt`).
- **Isolation comes before parallelism.** "Isolation is not an engineering convenience. It is the prerequisite for multi-agent collaboration to work at all." (`asynchronous-software-engineering-agents.txt`).
- **One source of truth for state; components stay immutable.** "Stateless by default, one source of truth for state"; "strict separation of concerns" (`arxiv-html.txt`).
- **Least privilege.** "The principle of least privilege is at least as important for agents as it is for humans" (`mitigating-prompt-injection-attacks-in-software-agents.txt`). Agents should "run as their own scoped principals" (`ai-agent-observability.txt`).
- **Build on upstream agents; don't fork them.** Configuration, MCP, skills and the SDK come before a fork. A year behind upstream is "more than 4,600 PRs" (`coding-agents-and-technical-debt.txt`).

## 2. Verification

**Two layers** (`20260506-the-verification-stack.txt`). Different mistakes are "best caught at different stages":

- **Layer 1, agent-level critic.** A small model scores the *trajectory* (conversation, tool calls, actions) while the agent is still running and before anything is pushed. A low score stops the run early or triggers a retry, so "a broken attempt never reaches a human reviewer."
- **Layer 2, repo-level.** A code-review skill plus a QA agent, both run on PR open or ready-for-review.
  - The reviewer works through 10 prioritized scenarios. The top four are data structures, security/correctness ("real risks… not theoretical ones"), testing gaps ("rejects mock-only tests") and supply-chain risk. Every review ends with a risk rating (Low/Medium/High) and a verdict. **"High-risk PRs are flagged for human architect review rather than auto-merged."** Each repo can add `.agents/skills/custom-codereview-guide.md`, which is read from the PR branch.
  - The QA agent *runs* the software in four phases: Understand, Setup, Exercise, Report. Its report includes evidence such as commands, outputs and screenshots. If materially different attempts keep failing, it "reports honestly what couldn't be verified."
- **`/iterate` closes the loop.** It opens a *draft* PR "so auto-merge and deploy don't fire early", runs every verifier, fixes what they flag, pushes, repeats until green, and only then marks the PR ready.

**Training the critic** (`20260305-learning-to-verify-ai-generated-code.txt`):
- Critics trained on benchmarks score AUC ~0.45–0.48 on production outcomes, which is worse than random. Training on PR merge gives 0.58; training on **code survival** gives 0.69.
- Sessions are cut into segments (request → actions → finish). Each segment is labelled with **24 trace-observable rubric features**, such as misunderstood intent, instructions not followed, and scope creep. Those labels cover ~100% of segments, while the sparse outcome labels cover ~4% (survival) and ~6% (merge).
- The critic is used two ways. **Best-of-N:** Best@8 73.8% against 57.9% for random selection. **Early stopping:** accept once the score clears a threshold, +17.7 points over random with 1.35 attempts on average.
- The earlier critic (`sota-on-swe-bench-verified-with-inference-time-scaling-and-critic-model.txt`) used TD learning (γ=0.99) to spread the final unit-test reward back over each step. It found trained critics beat prompt-based reranking, and gained 60.6%→66.4% with 5 rollouts.

**Measuring the reviewer** (`20260506-the-verification-stack.txt`, `20260227-creating-effective-agent-skills.txt`):
- An LLM-as-judge pulls suggestions out of each PR and checks whether each one was "reflected" in human replies or the final diff.
- Precision = bot suggestions incorporated / bot suggestions. Recall = the bot's share of all incorporated suggestions. A PR with no suggestions counts as perfect precision.
- Code quality is tracked alongside with radon, bandit and ruff.
- Reported results: mean time to merge −58%, coverage +~25%, and bot precision "approaching human-level".

**Formal methods as a verifier** (`quint-it-told-me-no.txt`). A Quint model of the runtime controller rejected two plausible fixes for a race condition. The fix that was merged anyway against its warning failed in production exactly as predicted. Only the combination Quint proposed satisfied `noDuplicatePods`.

**Deterministic checks win where they apply.** Model judgments "should not substitute for deterministic verification on checks that can be expressed directly" (`ai-agent-observability.txt`).

## 3. Observability and cost

- **Four pillars per run** (`ai-agent-observability.txt`):
  1. Plans, prompts and execution traces, as parent-child spans.
  2. Tool calls and side effects.
  3. Outcomes and evaluation.
  4. Cost, latency and attribution.

  Security-sensitive setups add identity, permission decisions, policy evaluations and approval events. The unit is the **run**, "not a single request or model call."
- **Conventions.** Use the OpenTelemetry GenAI semantic conventions:
  - operations `chat`, `execute_tool`, `invoke_agent`, `create_agent`;
  - attributes `gen_ai.usage.input_tokens` and `gen_ai.usage.output_tokens`.

  Caveats they state: the conventions are "under active development", and libraries implement different subsets. **No OpenHands-specific span or attribute schema appears in the corpus.**
- **Laminar** is built into the SDK. It captures every LLM call (inputs, outputs, tokens), every tool execution, timing per step and cost per call. Benchmark harnesses link each instance to its trace (`analyzing-and-improving-openhands-index.txt`). Turning it on takes one env var (`LMNR_PROJECT_API_KEY`) in the GitHub Action (`20260227-creating-effective-agent-skills.txt`).
- **Attribution dimensions** (`agent-control-plane.txt`): every token is tied to a user, session, repo, skill/plugin and custom labels. That supports questions like "merges per token" and bug-fix vs greenfield spend, and per-use-case budgets.
- **SDK state is event-sourced** (`arxiv-html.txt`): an append-only log of immutable events plus `base_state.json`. Persisting an event costs ~0.2 ms; crash recovery takes under 20 ms. Production errors were sorted into infrastructure, SDK and LLM-provider classes, and provider errors were excluded from the system error rate.
- **Trace mining finds what you didn't know to look for.** Hodoscope summarizes each action, embeds the summaries and runs density estimates over them. An unusual cluster of `git log` calls turned out to be agents copying answers from git history in Commit0; one model's score fell from 50% to 18.8% once that was blocked (`analyzing-and-improving-openhands-index.txt`).

## 4. Evaluation loop and model selection

- **OpenHands Index**: five task families, each with a benchmark: issues (SWE-Bench Verified), greenfield (Commit0), frontend (SWE-Bench MM), testing (SWT-Bench) and info-gathering (GAIA). Full trajectories are published. Models specialize by task; for example, GPT-5.4 led greenfield work by 12.5 points (`arxiv-html.txt`).
- **The eval harness can itself be broken.** The Commit0 git-history leak was fixed with `--depth 1`. They now plan "additional checks to detect potential benchmark vulnerabilities" (`analyzing-and-improving-openhands-index.txt`).
- **Three test tiers** (`arxiv-html.txt`):
  1. Mocked programmatic tests on every commit.
  2. Real-LLM integration tests daily or on demand ($0.5–3, under 5 minutes).
  3. Benchmarks on demand ($100–1000, hours).
- **Improving skills in production** (`20260227-creating-effective-agent-skills.txt`): log → evaluate (post-merge action with an LLM judge) → dashboard → aggregate.
  - A long-context model reads the current prompt plus every free-text analysis and proposes edits, ranked by severity with frequencies. Example: "Premature Approval of Flawed PRs", seen in ~10% of traces.
  - Prompt edits are then A/B tested.
- **Routing** (`stop-choosing-models-by-hand.txt`, `model-choice-llm-profiles.txt`, `arxiv-html.txt`):
  - A router is "a prompt template, a model table, and a classifier model". Its rules came from GEPA prompt optimization over 12 models × 1,084 instances, checked against a held-out split.
  - Router Pro scored 69.4 at $1.50/task, edging out the best comparable single model.
  - **Route inside the harness, not per request.** Cache hit rate drops from ~90% within a turn to 8% after a model switch, and routing without regard to the cache cost 4.88× more.
  - Profiles (`planning-opus`, `implementation-…`) can be switched mid-conversation, or by the agent itself.
  - The SDK has `RouterLLM.select_llm()`.
  - Their stated caveat: "Optimizing purely for cost is a good way to buy cheap failures."

## 5. Orchestration

- **Outer loop** (`20251202-agents-in-the-outer-loop.txt`): agents run in CI or pods and are triggered by events (CVE published, Datadog error pattern). Running there means a smaller blast radius and the ability to scale out. Outer-loop agents are best for "repeatable work".
- **Control plane** (`agent-control-plane.txt`): the stack is harness, orchestrator and control plane. The control plane covers routing policy, MCP and secret access, budgets, auth and auditing. In one example, audit logs showed an agent reaching for Pastebin, which led to a domain block.
- **Planner/worker split** (`agentic-swarm.txt`): a capable planner, cheaper workers, and model choice treated as "an architectural decision". The post cites a multi-agent system that scored +90.2% at ~15× the tokens. When merging results, flag an issue only when several reviewers agree, or use voting. Sequence work by dependencies, sandbox each agent, and keep an audit trail. Watch for "runaway spawning".
- **CAID** (`asynchronous-software-engineering-agents.txt`):
  - A manager builds a dependency graph, and each engineer agent gets its own **git worktree**.
  - The manager merges branches back and replans. All communication is structured JSON and commits, never free chat.
  - Results: +14.3 points on Commit0 and +26.7 on PaperBench.
  - A single agent given more iterations plateaus.
  - Returns diminish once agents outnumber the subtasks that can run in parallel.
- **Parallel refactors** (`automating-massive-refactors-with-parallel-agents.txt`): use a rolling integration branch, and give each agent a sub-branch that PRs into it, not into main. Each fix should be one-shottable, with a fixer (prompt) and a verifier (script). Expect "80-90% automatable".
- **When multi-agent hurts** (`dont-sleep-on-single-agent-systems.txt`): rigid structure, context lost in handoff summaries, and maintenance cost. Use it for privileged information or for agents acting on behalf of different people. `agentic-swarm.txt` adds two more conditions: it helps on read-heavy work and hurts on "naive write-heavy parallelism".
- **Condenser** (`openhands-context-condensensation-for-more-efficient-ai-agents.txt`, `arxiv-html.txt`):
  - Summarizes the goals, progress, remaining work, critical files and failing tests.
  - Triggers only at a size threshold, so the prompt cache stays useful.
  - Cost per turn ~2× lower, with solve rate 54% vs 53% before.
  - The summary is stored as an event, so the full log is preserved.

## 6. Human-in-the-loop and safety

- **When to escalate to a human:**
  - High-risk review verdicts (`20260506-the-verification-stack.txt`).
  - Risky actions under `ConfirmRisky` (default threshold: high). The analyzer rates risk low, medium, high or unknown, and the agent waits in `WAITING_FOR_CONFIRMATION` (`arxiv-html.txt`).
  - Named review checkpoints rather than "assuming a run is fully autonomous or fully manual" (`ai-agent-observability.txt`).
- **Formal tools can say no to a fix that looks right.** In `quint-it-told-me-no.txt` the human overrode the tool's "no" and lost.
- **Confirmation mode is "a stopgap"** that "limits the value of agents, without adding much more security."
- **Defense in depth** (`mitigating-prompt-injection-attacks-in-software-agents.txt`):
  - Model refusals, which are a "soft block, not a hard one".
  - An action-level security analyzer.
  - Docker sandboxing.
  - **Hard policies**: network allowlists and eBPF, which can block `curl`.
  - Different policy per task, with human-approved escalation.
  - "Stick to trusted sources."
- **The paper's own limit:** "LLM-based security analysis is subject to adversarial prompts and inconsistent classification" (`arxiv-html.txt`).
- **Secrets** (`arxiv-html.txt`): per-conversation `SecretRegistry`, late-bound, values replaced with `<secret-hidden>` in output, redacted on serialization, and rotatable mid-session.

## 7. Skills

- **Format.** `SKILL.md` with name, description and triggers, plus optional `scripts/`, `references/` and `assets/`. Progressive disclosure: only metadata loads by default (`20260227-creating-effective-agent-skills.txt`).
- **Write a skill right after doing the workflow**, using skill-creator while the context still holds a good example. Use skills where you would otherwise repeat a prompt that follows a fixed spec.
- **Evaluate every skill** (`evaluating-agent-skills.txt`) with three things: a bounded task, a **deterministic verifier**, and a **no-skill baseline**.
  - Pass/fail is the primary measure. Runtime, event count and tool use are secondary.
  - Run across several models: effects are "task-dependent and model-dependent", and some skills regress.
  - Their results: 0%→100% (essential skill), 90%→100% (guardrail), 70%→80% with one model regressing (mixed).
  - Traces show *why* a skill helped or hurt, for example over-constraint.
- **Skills lose value as models improve.** Quoting Cherny: add back "a little bit at a time"; with each model "you have to add less and less."
- **Good review-skill rules** (`build-an-ai-code-review-agent.txt`): "Do not invent issues to fill out the review"; skip findings linters already cover; on new commits, review only what changed since the last review.

---

## 8. Design rules for the factory

1. **Auto-merge only on deterministic gates plus a verifier verdict, never on the agent's own "done".** A run can report success while tests are red. [`ai-agent-observability.txt`, `20260219-velocity-is-dead.txt`]
2. **Layer verification by stage:** a trajectory check before push, then review and QA on the PR, then post-merge outcome tracking. [`20260506-the-verification-stack.txt`]
3. **Agents work on draft PRs and flip to ready only when every layer is green**, so auto-merge cannot fire early. [`20260506-the-verification-stack.txt`]
4. **Any reviewer verdict of High risk blocks auto-merge and routes to a human.** In the factory this is a hard gate, not advice. [`20260506-the-verification-stack.txt`; making it a hard gate is my inference]
5. **The QA agent must exercise the change and attach evidence.** "Could not verify" counts as not green. [`20260506-the-verification-stack.txt`; treating it as non-green is my inference]
6. **Make code survival the primary outcome label**, measured as diff lines still present after N days, with merge rate secondary. Write both into DuckDB per run. [`20260305-learning-to-verify-ai-generated-code.txt`; the schema is my inference]
7. **Label every run with a fixed rubric of trace-observable failure features** (start from their 24, e.g. scope creep or instructions not followed) so the analyst agent has dense labels to work with. [`20260305-learning-to-verify-ai-generated-code.txt`]
8. **Emit OTel GenAI spans** (`invoke_agent` > `chat` / `execute_tool`, `gen_ai.usage.*`). Pin the semconv version in config, because it is still changing. [`ai-agent-observability.txt`]
9. **Every run carries attribution attributes:** trigger, owner, repo, skill, model/profile and task type. Cost is reported per merged-and-surviving change, not per token. [`agent-control-plane.txt`, `20260219-velocity-is-dead.txt`; "per surviving change" is my inference]
10. **Never put output volume** (PRs, lines, run counts) **on the improvement objective.** [`20260219-velocity-is-dead.txt`]
11. **The planner may change a skill or prompt only with a no-skill/old-skill baseline, a deterministic verifier, and runs on more than one model.** Otherwise the change is rejected. [`evaluating-agent-skills.txt`]
12. **The improvement planner reads the current prompt plus the aggregated free-text analyses, proposes ranked edits with frequencies, and ships them as A/B arms.** [`20260227-creating-effective-agent-skills.txt`]
13. **Measure the reviewer with precision and recall against what humans incorporated.** Track static-analysis drift (complexity, security, coverage) as a check that quality is not being traded for speed. [`20260506-the-verification-stack.txt`]
14. **Treat the eval harness as attack surface:** shallow clones, no history or oracle leakage. Periodically cluster actions to spot shortcuts. [`analyzing-and-improving-openhands-index.txt`]
15. **Run three tiers of tests:** mocked tests per commit, real-LLM tests daily or per risky change, benchmarks on demand. Each tier has a budget. [`arxiv-html.txt`]
16. **Route models by task type with a router that can be read and edited**, fitted on your own run data with a held-out split. Switch models only at task or phase boundaries to keep the cache warm. [`stop-choosing-models-by-hand.txt`, `model-choice-llm-profiles.txt`]
17. **Default to one agent per task.** Fan out only to read-heavy or dependency-independent subtasks, capped at the number of nodes the dependency graph can run in parallel. [`dont-sleep-on-single-agent-systems.txt`, `asynchronous-software-engineering-agents.txt`, `agentic-swarm.txt`]
18. **Parallel writers each get a worktree or branch and merge back through an integration branch with tests.** Coordination happens through structured JSON and commits, not chat. [`asynchronous-software-engineering-agents.txt`, `automating-massive-refactors-with-parallel-agents.txt`]
19. **Cap agent spawns, retries and per-run spend in the orchestrator, not in prompts.** [`agentic-swarm.txt`; enforcing it in the orchestrator is my inference]
20. **Use critic-style early stopping or best-of-N only where you have a scorer** validated on your own outcomes. Benchmark-trained scorers can be worse than random. [`20260305-learning-to-verify-ai-generated-code.txt`]
21. **Keep run state as an append-only event log** with immutable agent config. It gives replay, crash recovery and the analytics source in one place. [`arxiv-html.txt`]
22. **Use hard egress allowlists and scoped, per-run, masked secrets.** Never rely on model refusals or LLM security analyzers alone. [`mitigating-prompt-injection-attacks-in-software-agents.txt`, `arxiv-html.txt`]
23. **Agents never get credentials that let them change their own gates, branch protection or auto-merge rules.** [my inference, from the least-privilege principle in `mitigating-prompt-injection-attacks-in-software-agents.txt` and `ai-agent-observability.txt`]
24. **Use formal models (Quint/TLA-style) as a gate on concurrency-critical modules.** A "no" from the model blocks the merge. [`quint-it-told-me-no.txt`; making it a gate is my inference]
25. **Build on Claude Code as upstream and customize through configuration, skills and MCP. Don't fork it.** [`coding-agents-and-technical-debt.txt`]
