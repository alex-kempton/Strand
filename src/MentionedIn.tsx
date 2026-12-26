import type { Interpretation } from "./api";

export function MentionedIn(props: { by: Interpretation[]; onOpen: (id: string) => void }) {
  if (props.by.length === 0) return null;
  return (
    <p className="mentioned">
      Mentioned in{" "}
      {props.by.map((i) => (
        <button key={i.id} onClick={() => props.onOpen(i.id)}>
          {i.title}
        </button>
      ))}
    </p>
  );
}
