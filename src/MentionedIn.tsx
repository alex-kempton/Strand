import type { Memo } from "./api";

export function MentionedIn({ memos, onOpen }: { memos: Memo[]; onOpen: (id: string) => void }) {
  if (memos.length === 0) return null;
  return (
    <p className="mentioned">
      Mentioned in{" "}
      {memos.map((m) => (
        <button key={m.id} onClick={() => onOpen(m.id)}>
          {m.title}
        </button>
      ))}
    </p>
  );
}
