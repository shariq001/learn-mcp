import { z } from "zod";

/**
 * Notes storage on Workers KV.
 *
 * KV is a shared store: every copy of the Worker, in every region, reads the
 * same namespace. That is what lets the server stay stateless. Nothing here
 * keeps notes in a module-level variable, because Cloudflare may run several
 * copies of the Worker and may stop any of them between requests.
 */

/** The kinds of note Stockroom's sales reps write. */
export const noteKindSchema = z.enum(["call", "meeting", "task", "other"]);
export type NoteKind = z.infer<typeof noteKindSchema>;

/** A note as stored in KV and returned by get_note and create_note. */
export const noteSchema = z.object({
  id: z.string(),
  text: z.string(),
  kind: noteKindSchema,
  createdAt: z.string().describe("When the note was saved, in ISO 8601 form."),
});
export type Note = z.infer<typeof noteSchema>;

/** A short version of a note for list_notes, built from KV metadata. */
export const noteSummarySchema = z.object({
  id: z.string(),
  preview: z.string(),
  kind: noteKindSchema,
  createdAt: z.string(),
});
export type NoteSummary = z.infer<typeof noteSummarySchema>;

/** What we keep in each key's KV metadata, so list_notes needs no value reads. */
interface NoteMetadata {
  createdAt: string;
  kind: NoteKind;
  preview: string;
}

const KEY_PREFIX = "note:";

/**
 * The largest value Date.now() can produce in 13 digits (the year 2286).
 * Used to turn a timestamp into a key that sorts newest first.
 */
const MAX_TIMESTAMP = 9_999_999_999_999;

/**
 * Build a note id that KV lists newest first.
 *
 * KV returns keys in ascending lexicographic order and cannot list backwards.
 * So the id starts with an *inverted* millisecond timestamp: a note saved
 * later gets a smaller number and therefore an earlier key. The random suffix
 * keeps ids unique when two notes share a millisecond.
 *
 * Ids look like `0001234567890-ab12cd34`, where the first part is opaque to
 * callers and only used for ordering.
 */
export function createNoteId(createdAt: number): string {
  const inverted = String(MAX_TIMESTAMP - createdAt).padStart(13, "0");
  const random = crypto.randomUUID().replaceAll("-", "").slice(0, 8);
  return `${inverted}-${random}`;
}

function keyFor(id: string): string {
  return `${KEY_PREFIX}${id}`;
}

/** Collapse whitespace so a preview stays one short line. */
function previewOf(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= 120 ? flat : `${flat.slice(0, 119)}…`;
}

export async function listNotes(
  kv: KVNamespace,
  options: { limit: number; cursor?: string },
): Promise<{ notes: NoteSummary[]; nextCursor: string | null }> {
  const page = await kv.list({
    prefix: KEY_PREFIX,
    limit: options.limit,
    cursor: options.cursor,
  });

  // Metadata carries everything the list needs, so this does not read values.
  const notes = page.keys.map((key): NoteSummary => {
    const metadata = (key.metadata ?? {}) as Partial<NoteMetadata>;
    return {
      id: key.name.slice(KEY_PREFIX.length),
      preview: metadata.preview ?? "(no preview)",
      kind: metadata.kind ?? "other",
      createdAt: metadata.createdAt ?? "",
    };
  });

  return {
    notes,
    nextCursor: page.list_complete ? null : (page.cursor ?? null),
  };
}

export async function getNote(
  kv: KVNamespace,
  id: string,
): Promise<Note | null> {
  const stored = await kv.get(keyFor(id), "json");
  return stored === null ? null : (stored as Note);
}

export async function createNote(
  kv: KVNamespace,
  input: { text: string; kind: NoteKind },
): Promise<Note> {
  const createdAt = Date.now();
  const note: Note = {
    id: createNoteId(createdAt),
    text: input.text,
    kind: input.kind,
    createdAt: new Date(createdAt).toISOString(),
  };

  const metadata: NoteMetadata = {
    createdAt: note.createdAt,
    kind: note.kind,
    preview: previewOf(note.text),
  };

  await kv.put(keyFor(note.id), JSON.stringify(note), { metadata });
  return note;
}

/** Delete a note, returning it so the caller can report what was removed. */
export async function deleteNote(
  kv: KVNamespace,
  id: string,
): Promise<Note | null> {
  const note = await getNote(kv, id);
  if (note === null) return null;

  await kv.delete(keyFor(id));
  return note;
}
