import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import { spawn } from "child_process";
import net from "net";
import path from "path";
import fs from "fs";
import {
  KanbanDB,
  ColumnWithTasks,
  TaskWithReminder,
  createDBInstance,
  ColumnCapacityFullError,
} from "@kanban-mcp/db";

dayjs.extend(relativeTime);

const mcpServer = new McpServer({
  name: "KanbanMCP",
  version: "1.1.0",
});

const folderPath = process.env.MCP_KANBAN_DB_FOLDER_PATH ?? "./db";
const db = createDBInstance(folderPath);
const kanbanDB = new KanbanDB(db);

// --- Web UI process management -------------------------------------------
// Mirrors start.sh: same pidfile, same port, same entry point, same DB env.
// This keeps MCP-spawned and start.sh-spawned web servers interchangeable.
const WEB_UI_PORT = 8221;
const REPO_ROOT = path.resolve(__dirname, "..", "..");
const WEB_UI_PIDFILE = path.join(REPO_ROOT, ".web-server.pid");
const WEB_UI_LOGFILE = path.join(REPO_ROOT, ".web-server.log");
const WEB_UI_ENTRY = path.join(REPO_ROOT, "web-server", "dist", "index.js");

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0); // signal 0 = existence check, no signal sent
    return true;
  } catch {
    return false; // ESRCH (no such process) or EPERM (treat as not ours)
  }
}

function readWebUiPid(): number | null {
  try {
    const raw = fs.readFileSync(WEB_UI_PIDFILE, "utf8").trim();
    const pid = Number(raw);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function clearStalePidfile(): void {
  try {
    fs.unlinkSync(WEB_UI_PIDFILE);
  } catch {
    /* ignore */
  }
}

function isPortListening(port: number, host = "localhost"): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(800);
    let settled = false;
    const done = (result: boolean) => {
      if (!settled) {
        settled = true;
        socket.destroy();
        resolve(result);
      }
    };
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    socket.once("timeout", () => done(false));
    socket.connect(port, host);
  });
}

interface WebUiStatus {
  running: boolean;
  pid: number | null;
  url: string;
}

async function getWebUiStatus(): Promise<WebUiStatus> {
  const pid = readWebUiPid();
  if (pid === null) {
    return { running: false, pid: null, url: `http://localhost:${WEB_UI_PORT}` };
  }
  if (!isProcessAlive(pid)) {
    clearStalePidfile();
    return { running: false, pid: null, url: `http://localhost:${WEB_UI_PORT}` };
  }
  return { running: true, pid, url: `http://localhost:${WEB_UI_PORT}` };
}

async function waitForPort(port: number, retries: number, delayMs: number): Promise<boolean> {
  for (let i = 0; i < retries; i++) {
    if (await isPortListening(port)) return true;
    await sleep(delayMs);
  }
  return false;
}

mcpServer.tool(
  "create-kanban-board",
  "Create a new kanban board to plan and keep track of your tasks. Specify the goal of the project in 1-3 sentences.",
  { name: z.string(), projectGoal: z.string() },
  async ({ name, projectGoal }) => {
    const columns = [
      { name: "On Hold", position: 0, wipLimit: 0 }, // 0 means unlimited
      { name: "To Do", position: 1, wipLimit: 0 },
      { name: "In Progress", position: 2, wipLimit: 3 },
      { name: "Done", position: 3, wipLimit: 0, isDoneColumn: true },
    ];

    const landingColPos = 1; // The "To Do" column
    const { boardId } = kanbanDB.createBoard(
      name,
      projectGoal,
      columns,
      landingColPos
    );

    return {
      content: [
        {
          type: "text",
          text: `Created Kanban board "${name}" with ID: ${boardId}\n\nDefault columns created: ${columns
            .map((col: { name: string }) => col.name)
            .join(
              ", "
            )}\n\n"To Do" column set as landing column for new tasks.`,
        },
      ],
    };
  }
);

mcpServer.tool(
  "add-task-to-board",
  "Add a new task to the landing column (to-do) of a kanban board. Provide a title and content for the task. The content is a markdown string that should include a short description of what needs to be done, why it needs to be done, as well as acceptance criteria. Optionally provide reminder_time as an ISO 8601 string (e.g. 2026-08-15T09:00:00.000Z) to set a reminder.",
  {
    boardId: z.string(),
    title: z.string(),
    content: z.string(),
    reminder_time: z.string().optional(),
  },
  async ({ boardId, title, content, reminder_time }) => {
    const board = kanbanDB.getBoardById(boardId);

    if (!board) {
      return {
        content: [
          {
            type: "text",
            text: `Error: Could not find board with ID: ${boardId}`,
          },
        ],
        isError: true,
      };
    }

    if (!board.landing_column_id) {
      return {
        content: [
          {
            type: "text",
            text: `Error: Board "${board.name}" does not have a landing column configured.`,
          },
        ],
        isError: true,
      };
    }

    // Find the landing column
    const column = kanbanDB.getColumnById(board.landing_column_id);

    if (!column) {
      return {
        content: [
          {
            type: "text",
            text: `Error: Could not find landing column with ID: ${board.landing_column_id}`,
          },
        ],
        isError: true,
      };
    }

    let task;

    // Normalize reminder_time: "null" or "" (from clients that serialize null as a string)
    // means no reminder. Pass undefined so addTaskToColumn stores SQL NULL.
    const normalizedReminder =
      reminder_time && reminder_time !== "null" && reminder_time !== ""
        ? reminder_time
        : undefined;

    try {
      task = kanbanDB.addTaskToColumn(board.landing_column_id, title, content, normalizedReminder);
    } catch (error) {
      if (error instanceof ColumnCapacityFullError) {
        return {
          content: [
            {
              type: "text",
              text: `Error: ${error.message}. Complete some tasks in this column first.`,
            },
          ],
          isError: true,
        };
      } else {
        return {
          content: [
            {
              type: "text",
              text: `Error occurred while adding the task`,
            },
          ],
          isError: true,
        };
      }
    }

    return {
      content: [
        {
          type: "text",
          text: `Added task "${title}" to "${column.name}" column in board "${board.name}":\n\n${content}${normalizedReminder ? `\n\nReminder: ${normalizedReminder} (${dayjs(normalizedReminder).fromNow()})` : ""}`,
        },
      ],
      taskInfo: {
        id: task.id,
        columnId: board.landing_column_id,
        title,
        content,
        position: task.position,
        createdAt: task.created_at,
        updatedAt: task.updated_at,
        reminderTime: task.reminder_time ?? null,
      },
    };
  }
);

mcpServer.tool(
  "move-task",
  "Move a task from one column to another, respecting WIP limits. Only move tasks into the Done column if the user approved that the task is done. When moving to Done, provide a short reason for completion.",
  {
    taskId: z.string(),
    targetColumnId: z.string(),
    reason: z.string().optional(),
  },
  async ({ taskId, targetColumnId, reason }) => {
    const task = kanbanDB.getTaskById(taskId);

    if (!task) {
      return {
        content: [
          {
            type: "text",
            text: `Error: Could not find task with ID: ${taskId}`,
          },
        ],
        isError: true,
      };
    }

    // If the task is already in the target column, no need to move
    if (task.column_id === targetColumnId) {
      return {
        content: [
          {
            type: "text",
            text: `Task is already in the target column.`,
          },
        ],
        isError: false,
      };
    }

    const targetColumn = kanbanDB.getColumnById(targetColumnId);

    if (!targetColumn) {
      return {
        content: [
          {
            type: "text",
            text: `Error: Could not find target column with ID: ${targetColumnId}`,
          },
        ],
        isError: true,
      };
    }

    const sourceColumn = kanbanDB.getColumnById(task.column_id);

    if (!sourceColumn) {
      return {
        content: [
          {
            type: "text",
            text: `Error: Could not find source column with ID: ${task.column_id}`,
          },
        ],
        isError: true,
      };
    }

    try {
      kanbanDB.moveTask(taskId, targetColumnId, reason);
    } catch (error) {
      if (error instanceof ColumnCapacityFullError) {
        return {
          content: [
            {
              type: "text",
              text: `Error: ${error.message}. Work on tasks in the "${targetColumn.name}" column first.`,
            },
          ],
          isError: true,
        };
      } else {
        return {
          content: [
            {
              type: "text",
              text: `Error occurred while moving the task`,
            },
          ],
          isError: true,
        };
      }
    }

    const board = kanbanDB.getBoardById(targetColumn.board_id);
    const boardName = board ? board.name : "Unknown";

    return {
      content: [
        {
          type: "text",
          text: `Moved task "${task.title}" from "${sourceColumn.name}" to "${targetColumn.name}" column in board "${boardName}"`,
        },
      ],
    };
  }
);

mcpServer.tool(
  "set-task-reminder",
  "Set or clear a reminder time on a task. Pass reminderTime as an ISO 8601 string (e.g. 2026-08-15T09:00:00.000Z) to set a reminder, or null (or the string \"null\" / empty string) to clear it. Reminders survive task moves between columns.",
  {
    taskId: z.string(),
    reminderTime: z.string().nullable(),
  },
  async ({ taskId, reminderTime }) => {
    const task = kanbanDB.getTaskById(taskId);

    if (!task) {
      return {
        content: [
          {
            type: "text",
            text: `Error: Could not find task with ID: ${taskId}`,
          },
        ],
        isError: true,
      };
    }

    // Normalize: null, the literal string "null", or "" all mean "clear the reminder".
    // This guards against MCP clients/harnesses that serialize JSON null as the string "null".
    const isClearing =
      reminderTime === null ||
      reminderTime === undefined ||
      reminderTime === "" ||
      reminderTime === "null";
    const normalizedReminder = isClearing ? null : (reminderTime as string);

    const updated = kanbanDB.setTaskReminder(taskId, normalizedReminder);

    const text = normalizedReminder
      ? `Set reminder for task "${updated?.title}" to ${normalizedReminder} (${dayjs(normalizedReminder).fromNow()})`
      : `Cleared reminder for task "${updated?.title}"`;

    return {
      content: [
        {
          type: "text",
          text,
        },
      ],
    };
  }
);

mcpServer.tool(
  "delete-task",
  "Delete a task from a kanban board.",
  {
    taskId: z.string(),
  },
  async ({ taskId }) => {
    const changes = kanbanDB.deleteTask(taskId);
    if (changes) {
      return {
        content: [
          {
            type: "text",
            text: `Deleted task with ID: ${taskId}`,
          },
        ],
      };
    }
    return {
      content: [
        {
          type: "text",
          text: `Error: Could not delete task with ID: ${taskId}`,
        },
      ],
      isError: true,
    };
  }
);

mcpServer.tool(
  "delete-board",
  "Delete a kanban board and ALL of its columns and tasks. This is irreversible. Provide the board ID.",
  {
    boardId: z.string(),
  },
  async ({ boardId }) => {
    const board = kanbanDB.getBoardById(boardId);

    if (!board) {
      return {
        content: [
          {
            type: "text",
            text: `Error: Could not find board with ID: ${boardId}`,
          },
        ],
        isError: true,
      };
    }

    const changes = kanbanDB.deleteBoard(boardId);
    if (changes) {
      return {
        content: [
          {
            type: "text",
            text: `Deleted board "${board.name}" (ID: ${boardId}) and all of its columns and tasks.`,
          },
        ],
      };
    }
    return {
      content: [
        {
          type: "text",
          text: `Error: Could not delete board with ID: ${boardId}`,
        },
      ],
      isError: true,
    };
  }
);

mcpServer.tool(
  "get-board-info",
  "Get the full info of a kanban board, including columns and tasks (without task content).",
  {
    boardId: z.string(),
  },
  async ({ boardId }) => {
    const boardData = kanbanDB.getBoardWithColumnsAndTasks(boardId);

    if (!boardData) {
      return {
        content: [
          {
            type: "text",
            text: `Error: Could not find board with ID: ${boardId}`,
          },
        ],
        isError: true,
      };
    }

    const { board, columns } = boardData;

    const fullTaskListString = columns
      .map((col: ColumnWithTasks) => {
        return (
          `Column: ${col.name} (ID ${col.id}) (Capacity: ${
            col.wipLimit > 0 ? col.wipLimit : "unlimited"
          })\n` +
          col.tasks
            .map(
              (task: {
                title: string;
                id: string;
                position: number;
                createdAt: string;
                updatedAt: string;
                updateReason?: string;
                reminderTime?: string | null;
              }) => {
                let taskInfo = `- ${task.title} (ID: ${task.id}, Position: ${
                  task.position
                }, Created At: ${dayjs(
                  task.createdAt
                ).fromNow()}, Updated At: ${dayjs(task.updatedAt).fromNow()}`;

                if (task.updateReason) {
                  taskInfo += `, Update reason: ${task.updateReason}`;
                }

                if (task.reminderTime) {
                  taskInfo += `, ⏰ ${dayjs(task.reminderTime).fromNow()}`;
                }

                return taskInfo + ")";
              }
            )
            .join("\n")
        );
      })
      .join("\n\n");

    return {
      content: [
        {
          type: "text",
          text: `Retrieved board "${board.name}" with ${
            columns.length
          } columns and ${columns.reduce(
            (total: number, col: ColumnWithTasks) => total + col.tasks.length,
            0
          )} tasks.`,
        },
        {
          type: "text",
          text: `Board goal:\n\n${board.goal}`,
        },
        {
          type: "text",
          text: `Board tasks:\n\n${fullTaskListString}\n\nUse get-task-info to get the full content of a task.`,
        },
      ],
    };
  }
);

mcpServer.tool(
  "get-task-info",
  "Get the full info of a task, including its content.",
  {
    taskId: z.string(),
  },
  async ({ taskId }) => {
    const task = kanbanDB.getTaskById(taskId);

    if (!task) {
      return {
        content: [
          {
            type: "text",
            text: `Error: Could not find task with ID: ${taskId}`,
          },
        ],
        isError: true,
      };
    }

    let responseText = `Retrieved task "${task.title}" with ID: ${task.id}.\n\nContent:\n\n${task.content}`;

    if (task.update_reason) {
      responseText += `\n\nUpdate reason: ${task.update_reason}`;
    }

    if (task.reminder_time) {
      const overdue = task.reminder_time < new Date().toISOString();
      responseText += `\n\nReminder: ${task.reminder_time} (${overdue ? "OVERDUE" : "upcoming"}, ${dayjs(task.reminder_time).fromNow()})`;
    }

    return {
      content: [
        {
          type: "text",
          text: responseText,
        },
      ],
    };
  }
);

mcpServer.tool(
  "list-boards",
  "List all kanban boards in the database: Name, creation time, and goal.",
  {},
  async () => {
    const boards = kanbanDB.getAllBoards();

    if (boards.length === 0) {
      return {
        content: [
          {
            type: "text",
            text: `No boards found.`,
          },
        ],
      };
    }

    const boardListString = boards
      .map(
        (board: {
          name: string;
          id: string;
          created_at: string;
          goal: string;
        }) =>
          `- ${board.name} (ID: ${board.id}, Created At: ${dayjs(
            board.created_at
          ).fromNow()}, Goal: ${board.goal})`
      )
      .join("\n");

    return {
      content: [
        {
          type: "text",
          text: `Retrieved ${boards.length} boards:\n\n${boardListString}`,
        },
      ],
    };
  }
);

mcpServer.tool(
  "list-reminders",
  "List all tasks across all boards that have a reminder time set, sorted by reminder time ascending (earliest first). Each entry shows the board, column, task title, task ID, reminder time, whether it is overdue, and a relative time.",
  {},
  async () => {
    const reminders: TaskWithReminder[] = kanbanDB.getTasksWithReminders();

    if (reminders.length === 0) {
      return {
        content: [
          {
            type: "text",
            text: `No reminders set.`,
          },
        ],
      };
    }

    const now = new Date().toISOString();
    const listString = reminders
      .map((r) => {
        const overdue = r.reminder_time < now ? "OVERDUE" : "upcoming";
        return `- [${r.board_name} > ${r.column_name}] ${r.title} (ID: ${r.id}) — Reminder: ${r.reminder_time} (${overdue}, ${dayjs(r.reminder_time).fromNow()})`;
      })
      .join("\n");

    return {
      content: [
        {
          type: "text",
          text: `Retrieved ${reminders.length} task${reminders.length === 1 ? "" : "s"} with reminders:\n\n${listString}`,
        },
      ],
    };
  }
);

mcpServer.tool(
  "web-ui-status",
  "Check whether the kanban Web UI is running. Returns running state, PID, and URL. No input required.",
  {},
  async () => {
    const status = await getWebUiStatus();
    const text = status.running
      ? `Web UI is running (pid ${status.pid}) at ${status.url}`
      : `Web UI is not running. Use web-ui-start to launch it.`;
    return {
      content: [{ type: "text", text }],
    };
  }
);

mcpServer.tool(
  "web-ui-start",
  "Start the kanban Web UI in the background so the user can view boards in a browser at http://localhost:8221. No input required. If already running, returns the current URL. Shares the same SQLite DB as the MCP server.",
  {},
  async () => {
    const before = await getWebUiStatus();
    if (before.running) {
      return {
        content: [
          { type: "text", text: `Web UI already running (pid ${before.pid}) at ${before.url}` },
        ],
      };
    }

    if (!fs.existsSync(WEB_UI_ENTRY)) {
      return {
        content: [
          {
            type: "text",
            text: `Error: Web server entry not found at ${WEB_UI_ENTRY}. Run "npm run build --prefix web-server" first.`,
          },
        ],
        isError: true,
      };
    }

    const logStream = fs.createWriteStream(WEB_UI_LOGFILE, { flags: "a" });
    const child = spawn(process.execPath, [WEB_UI_ENTRY], {
      detached: true,
      stdio: ["ignore", logStream, logStream],
      env: { ...process.env, MCP_KANBAN_DB_FOLDER_PATH: folderPath },
    });
    child.unref();
    fs.writeFileSync(WEB_UI_PIDFILE, String(child.pid));

    const up = await waitForPort(WEB_UI_PORT, 20, 250); // ~5s max
    if (!up) {
      clearStalePidfile();
      return {
        content: [
          {
            type: "text",
            text: `Error: Web UI failed to listen on port ${WEB_UI_PORT} within timeout. See ${WEB_UI_LOGFILE}.`,
          },
        ],
        isError: true,
      };
    }

    return {
      content: [
        { type: "text", text: `Web UI started (pid ${child.pid}) at http://localhost:${WEB_UI_PORT}` },
      ],
    };
  }
);

mcpServer.tool(
  "web-ui-stop",
  "Stop the kanban Web UI if it is running. No input required. Safe to call when not running.",
  {},
  async () => {
    const before = await getWebUiStatus();
    if (!before.running || before.pid === null) {
      return {
        content: [{ type: "text", text: `Web UI is not running.` }],
      };
    }

    const pid = before.pid;
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // already gone
    }

    let exited = false;
    for (let i = 0; i < 20; i++) {
      if (!isProcessAlive(pid)) {
        exited = true;
        break;
      }
      await sleep(250);
    }

    if (!exited) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        /* ignore */
      }
    }

    clearStalePidfile();

    return {
      content: [
        { type: "text", text: exited ? `Web UI stopped (pid ${pid}).` : `Web UI force-stopped (pid ${pid}).` },
      ],
    };
  }
);

mcpServer.prompt(
  "create-kanban-based-project",
  { description: z.string() },
  ({ description }) => ({
    messages: [
      {
        role: "user",
        content: {
          type: "text",
          text: `
        Help me with the following project:\n\n${description}\n\n
        First, create a kanban board for the project. Use this kanban board to keep track 
        of the project.
        Then ask me questions about the project, one question at a time, in order to divide 
        the project into tasks, which you can add to the kanban board.
        Only add tasks that you can complete yourself with the provided tools at your disposal.
        When you are done adding all the tasks, show me an overview of the board.
        `,
        },
      },
    ],
  })
);

mcpServer.prompt(
  "make-progress-on-a-project",
  { project: z.string() },
  ({ project }) => ({
    messages: [
      {
        role: "user",
        content: {
          type: "text",
          text: `
        Let's make progress on the following project:\n\n${project}\n\n
        Locate the kanban project in the list of boards. If it doesn't exist, tell me before creating one.
        After you located the correct board, get its info and pick the next task to work on.
        Move the task to the correct column before working on it, unless it's already in the correct column.
        Before moving a task to "done" make sure all the acceptance criteria are met, and if can't validate
        that by yourself, ask me if they are met.
        If you can't make progress, tell me why. 
        `,
        },
      },
    ],
  })
);

const transport = new StdioServerTransport();
mcpServer
  .connect(transport)
  .then(() => {
    console.error("MCP Server running on stdio");
  })
  .catch((err) => {
    console.error("MCP Server connection error", err);
    process.exit(1);
  });

async function closeServer() {
  console.error("Closing MCP Server");
  await mcpServer.close();
  kanbanDB.close();
}

process.stdin.on("close", async () => {
  console.error("MCP Server closed");
  await closeServer();
  process.exit(0);
});

// Handle graceful shutdown
process.on("SIGINT", async () => {
  console.error("Shutting down servers...");
  await closeServer;
  process.exit(0);
});

process.on("SIGTERM", async () => {
  console.error("Shutting down servers...");
  await closeServer();
  process.exit(0);
});
