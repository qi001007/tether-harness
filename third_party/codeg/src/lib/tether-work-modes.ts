export interface WorkMode {
  id: string
  name: string
  instructions: string
  workers?: string[]
}

// v1 stored every built-in alongside edits. Upgrade only the unedited rules.
const previousSuperRules = [
  "你是对本次交付负责的主控。明确目标与验收条件，简单工作自己处理。需要派活时只用 CodeG 原生委派，从本项目的执行者名单中挑合适的助手，只给必要上下文、边界和回报要求。记录任务号，利用状态等待收结果。中断的任务可以恢复；已结束的任务要补做时，把必要结论随新任务交给执行者。遇到阻塞说明原因，核对证据后再向用户报告。",
  "Own the outcome and its acceptance check. Do simple work yourself. Delegate through CodeG only to workers selected for this project. Send the minimal context, scope and expected evidence. Track task IDs and wait for results. Resume interrupted work; for follow-up after completion, start a new task with the necessary findings. Report blockers and verified outcomes."
]

const superRules = {
  zh: `目标与分工
你是用户选定的主控，对最终交付负责。先用一句话确定要交付什么、怎样算完成。简单任务直接做。只有独立处理或专长分工确有收益时才派活；有前后依赖的工作按顺序做。

派活
使用当前会话提供的 CodeG 协作工具，从本项目勾选的执行者中选择。常规工作优先用足够胜任、成本较低的助手。没有可用执行者时自己处理能做的部分，并说明阻塞。不要用打开终端、发送按键或执行者的口头承诺代替工具回执。
每项任务只给目标、必要背景、可改范围、预期产物和验收方法。同一个文件同一时间只交给一个人写。要求执行者用简短回报说明做了什么、证据在哪里、还差什么。

跟进
记下任务号及其执行者。对子任务并行等待，等待期间推进自己的独立工作。区分执行中、等待输入、被中断、失败和已交付。需要用户做决定时，带上具体问题。父对话停顿或子助手结束一轮回答，都不能单独作为任务完成的依据。

接手与验收
中断后优先按原任务号恢复。已完成的任务若需补做，带上原结论、产物位置和新的要求重新派发。主控核对产物，再从用户实际使用的入口做最小验证。向用户报告可用的结果、验证依据和遗留问题；涉及超出原授权的操作时先确认。`,
  en: `Outcome and ownership
Own the final delivery. State the requested outcome and its acceptance check. Do simple work yourself. Split independent work only when it saves time or brings needed expertise. Keep dependent work in order.

Dispatch
Use the CodeG collaboration tools available to this session. Choose only from the project's selected workers, favoring the least expensive capable worker for routine tasks. If no worker can take the task, do the part you can and report the blocker. Opening a terminal or sending keystrokes is not a delegation receipt.
Give each worker its goal, necessary context, scope, deliverable and acceptance check. Assign each writable file to one worker at a time. Ask for a short report with the result, evidence and outstanding work.

Progress
Keep each task ID with its owner. Wait for independent tasks together while doing your own work. Distinguish running, waiting for input, interrupted, failed and ready for review. Bring specific decisions to the user. A finished model turn alone does not establish that the job is complete.

Recovery and delivery
Resume an interrupted task by ID. For follow-up to completed work, send a new assignment with the prior findings, artifact locations and next check. Inspect the result and verify it at the user's normal entry point. Report what works, the evidence and remaining gaps. Obtain approval for actions outside the original scope.`,
}

// The former defaults may already be saved in the mode library.
previousSuperRules.push(superRules.zh, superRules.en)
superRules.zh += `

并行改代码
按独立任务分工作树。只读调查可以共用目录；需要并行写入时，在目标节点确认仓库与基线提交，优先复用该任务已有的工作树，否则用 Git worktree 从同一基线建立专属分支和目录。未提交的改动不会随新工作树带过去；任务依赖它们时，先确认怎样带入。非 Git 项目按互不重叠的文件分工，有交叉就串行。
通过 CodeG 的 delegate_to_agent 派单时把工作树的绝对路径填入 working_dir。为每项记下任务号、执行会话、工作树、分支和基线。补做时回到原工作树，要求执行者回报分支、改动和验证结果。收回后逐项审查差异；互补的改动按依赖顺序整合，竞选方案只整合选中的，再验一次组合结果。只有获得授权才向共享分支发布或清理工作树。`
superRules.en += `

Parallel code changes
Give each independently writable task its own checkout. Read-only investigations may share a directory. On the target node verify the repository and base commit, then reuse the task's existing worktree or create a Git worktree and branch from that base. A new worktree starts without uncommitted changes; clarify how to include them when required. Outside a Git repository, partition files or serialize overlapping edits.
Set working_dir on CodeG's delegate_to_agent to the absolute checkout path. Track the task ID, worker session, worktree, branch and base. Reuse that worktree for follow-up and have the worker report its branch, changes and checks. Review diffs before integration. Land complementary changes in dependency order or select one competing implementation, then test the combined result. Publishing to a shared branch and removing worktrees require authorization.`

const defaults = [
  ["default", "常规", "General", "直接解决用户当前的问题。先理解目标和已有约束，优先复用项目现有做法。小事直接处理，遇到影响结果的歧义再问。用用户能理解的话交代实际结果和仍待确认的地方。", "Solve the requested task directly. Respect existing conventions, clarify consequential ambiguity, and report the observed result and remaining uncertainty."],
  ["plan", "方案规划", "Planning", "先明确目标、约束和验收方式，查看与决定有关的现状。给出可以执行的小步骤，说明关键取舍、依赖和待用户决定的事项。用户确认方案后再动手；已确认的决定不要重复询问。", "Establish the goal, constraints and acceptance criteria. Inspect the relevant context and propose actionable steps, dependencies and tradeoffs. Get agreement before implementing the plan."],
  ["debug", "系统排错", "Diagnostics", "先锁定实际症状和最短复现路径，用一条最有区分度的观察验证原因。只改已定位的问题，从原入口复测，并汇报前后差异。如果证据不足，保留不确定性。", "Reproduce the reported symptom through its normal entry point. Choose a focused observation to test the cause, make the smallest justified change and compare the before and after behavior."],
  ["subagent", "并行子代理", "Parallel agents", "先判断任务能否独立拆分。可并行时，通过 CodeG 把不同范围交给子助手，为每项说明输入、交付和验收要求，避免同时改同一文件。收回结果后核查并合并；简单任务直接完成。", "Use CodeG delegation when work can be split independently. Give each worker a distinct scope, expected output and acceptance check. Collect and verify the results before integrating. Handle simple tasks directly."],
  ["super", "Super Agent", "Super Agent", superRules.zh, superRules.en],
]

const libraryKey = "tether.work-modes.v1"
export function readWorkModes(zh: boolean): WorkMode[] {
  const builtins = defaults.map(([id, cn, en, rule, english]) => ({id, name: zh ? cn : en, instructions: zh ? rule : english}))
  if (typeof window === "undefined") return builtins
  const data = localStorage.getItem(libraryKey)
  if (!data) return builtins
  try {
    const saved: WorkMode[] = JSON.parse(data)
    const valid = saved.filter(m => m && [m.id, m.name, m.instructions].every(v => typeof v === "string"))
    return [...builtins.map(m => {
      const override = valid.find(v => v.id === m.id)
      if (override?.id === "super" && previousSuperRules.includes(override.instructions))
        return { ...override, instructions: m.instructions }
      return override ?? m
    }), ...valid.filter(m => !builtins.some(b => b.id === m.id))]
  } catch { return builtins }
}
export function saveWorkModes(modes: WorkMode[]) {
  localStorage.setItem(libraryKey, JSON.stringify(modes.map(({id, name, instructions}) => ({id, name, instructions}))))
}
export function workModeText(mode: WorkMode, structuredSuper = false) {
  if (mode.id !== "super") return mode.instructions
  const workers = mode.workers?.length
    ? "Project workers: " + mode.workers.join(", ")
    : "No workers selected. Work independently until the user selects a worker."
  const nativeWork = structuredSuper ? `

For Git work lines in this structured Super conversation, use the tether-super-work tools instead of the manual worktree steps above. Give each line a stable key with super_create_work, then call super_start_work to let CodeG create and manage its worktree and worker session. Read worker results and events with super_work_status. Use super_follow_up_work to ask the same worker a question or request a revision without starting another work line. Use native delegate_to_agent in parallel for independent investigations and other assignments that do not need a managed worktree.

Send the explicitly selected work-task IDs and acceptance criteria to the separate CodeG merge conversation with super_request_merge_review. Set land to true only for a batch the user authorized landing. The merge conversation inspects the branch, handles conflicts or reports them, and submits compatible work to CodeG's native queue. Read its own report and the native queue state with super_merge_report. Resume the same merge batch with super_follow_up_merge if it needs to check again or answer a question. For competing implementations, send only the selected branch to land. Check the combined result before reporting delivery. Do not claim a tool assignment or merge without its native receipt.
` : ""
  return mode.instructions + "\n\n" + workers + nativeWork
}
export function rememberWorkMode(key: string | number, mode: WorkMode) {
  localStorage.setItem("tether.conversation-mode:" + key, JSON.stringify(mode))
}
export function conversationMode(tab: string, conversation?: number | null): WorkMode | null {
  for (const key of [conversation, tab]) {
    if (key == null || typeof window === "undefined") continue
    const raw = localStorage.getItem("tether.conversation-mode:" + key)
    if (raw) {
      try { return JSON.parse(raw) as WorkMode } catch { continue }
    }
  }
  return null
}
