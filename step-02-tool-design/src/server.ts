import { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";

const NOTE_PREFIX = "note:";

const noteSchema = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string(),
  createdAt: z.string(),
});

type Note = z.infer<typeof noteSchema>;

const noteIdSchema = z
  .string()
  .uuid()
  .describe("The note ID, as returned by list_notes or create_note");

function noteKey(id: string): string {
  return `${NOTE_PREFIX}${id}`;
}

async function readNote(id: string): Promise<Note | null> {
  // "json" parses the stored value, so the tool gets a typed object back.
  return env.NOTES.get<Note>(noteKey(id), "json");
}

/**
 * A tool error the model can act on: MCP returns it as a normal result with
 * `isError: true`, so the conversation continues and the model can retry or
 * change its arguments, instead of the call throwing and the transport dying.
 */
function toolError(text: string) {
  return { isError: true as const, content: [{ type: "text" as const, text }] };
}

/**
 * Build a fresh MCP server for one request and register its tools.
 *
 * This runs on every request, so nothing here may be shared between requests:
 * each call gets its own McpServer instance. Notes live in Workers KV
 * (`env.NOTES`), a store every copy of the Worker can read, not in memory.
 */
export function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-02",
    version: "1.0.0",
  });

  server.registerTool(
    "list_notes",
    {
      description:
        "List the notes stored in this workspace, newest first by default. Use it to find a note's ID before calling get_note or delete_note.",
      inputSchema: z.object({
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(20)
          .describe("Maximum number of notes to return (1-50)"),
        sort: z
          .enum(["newest", "oldest", "title"])
          .default("newest")
          .describe("Order of the returned notes"),
      }),
      outputSchema: z.object({
        notes: z.array(
          z.object({
            id: z.string(),
            title: z.string(),
            createdAt: z.string(),
          }),
        ),
        total: z.number().int(),
        truncated: z.boolean(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ limit, sort }) => {
      try {
        const listed = await env.NOTES.list({ prefix: NOTE_PREFIX });
        const notes = (
          await Promise.all(
            listed.keys.map((key) => env.NOTES.get<Note>(key.name, "json")),
          )
        ).filter((note): note is Note => note !== null);

        notes.sort((a, b) => {
          if (sort === "title") return a.title.localeCompare(b.title);
          const order = a.createdAt.localeCompare(b.createdAt);
          return sort === "oldest" ? order : -order;
        });

        const output = {
          notes: notes.slice(0, limit).map(({ id, title, createdAt }) => ({
            id,
            title,
            createdAt,
          })),
          total: notes.length,
          truncated: notes.length > limit || !listed.list_complete,
        };

        return {
          content: [
            {
              type: "text",
              text: `Found ${output.total} note(s); showing ${output.notes.length}${output.truncated ? " (more exist)" : ""}.`,
            },
          ],
          structuredContent: output,
        };
      } catch {
        return toolError(
          "Could not read the notes from storage. Retry once; if it keeps failing, the NOTES store may be unavailable.",
        );
      }
    },
  );

  server.registerTool(
    "get_note",
    {
      description:
        "Read one note by ID, including its full body. Use list_notes first if you do not know the ID.",
      inputSchema: z.object({ id: noteIdSchema }),
      outputSchema: noteSchema,
      annotations: { readOnlyHint: true },
    },
    async ({ id }) => {
      try {
        const note = await readNote(id);
        if (!note) {
          return toolError(
            `Note ${id} not found. Call list_notes to see the available IDs.`,
          );
        }
        return {
          content: [
            { type: "text", text: `Note "${note.title}" (${note.id}).` },
          ],
          structuredContent: note,
        };
      } catch {
        return toolError(
          `Could not read note ${id} from storage. Retry once; if it still fails, call list_notes to check the ID.`,
        );
      }
    },
  );

  server.registerTool(
    "create_note",
    {
      description:
        "Create a note with a title and body, and return it with its new ID. Use it when the user wants to save or record something for later.",
      inputSchema: z.object({
        title: z
          .string()
          .min(1)
          .max(200)
          .describe("Short title shown in note lists"),
        body: z.string().min(1).max(10_000).describe("The note's full text"),
      }),
      outputSchema: noteSchema,
    },
    async ({ title, body }) => {
      const note: Note = {
        id: crypto.randomUUID(),
        title,
        body,
        createdAt: new Date().toISOString(),
      };
      try {
        await env.NOTES.put(noteKey(note.id), JSON.stringify(note));
      } catch {
        return toolError(
          "The note was not saved because storage is unavailable. Retry the same call; nothing was created, so there is no duplicate.",
        );
      }

      return {
        content: [
          { type: "text", text: `Created note "${title}" (${note.id}).` },
        ],
        structuredContent: note,
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      description:
        "Permanently delete one note by ID. This cannot be undone, so use list_notes or get_note to confirm the ID first.",
      inputSchema: z.object({ id: noteIdSchema }),
      outputSchema: z.object({
        deleted: z.boolean(),
        id: z.string(),
        title: z.string(),
      }),
      annotations: { destructiveHint: true },
    },
    async ({ id }) => {
      try {
        const note = await readNote(id);
        if (!note) {
          return toolError(
            `Note ${id} not found, so nothing was deleted. Call list_notes to see the available IDs.`,
          );
        }
        await env.NOTES.delete(noteKey(id));

        const output = { deleted: true, id, title: note.title };
        return {
          content: [
            { type: "text", text: `Deleted note "${note.title}" (${id}).` },
          ],
          structuredContent: output,
        };
      } catch {
        return toolError(
          `Could not delete note ${id}. It may still exist: call get_note before retrying.`,
        );
      }
    },
  );

  return server;
}
