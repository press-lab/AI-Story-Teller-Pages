import { useState } from "react";
import type { StoryCard } from "../types/adventure";
import { Field } from "./shared";

interface Props {
  card: StoryCard;
  cards: StoryCard[];
  onChange: (linkedCardIds: string[]) => void;
}

/** Plain list of linked cards with remove buttons and an Add picker. Links change recall only, never the model request. */
export function CardLinksEditor({ card, cards, onChange }: Props) {
  const [adding, setAdding] = useState(false);
  const linked = (card.linkedCardIds ?? []).flatMap(id => cards.find(entry => entry.id === id) ?? []);
  const linkedFrom = cards.filter(entry => entry.id !== card.id && entry.linkedCardIds?.includes(card.id));
  const available = cards.filter(entry => entry.id !== card.id && !card.linkedCardIds?.includes(entry.id))
    .sort((a, b) => a.title.localeCompare(b.title));
  return (
    <fieldset>
      <legend>Linked cards</legend>
      <p className="muted">When a linked card is in the scene, this card can be recalled even without a trigger word.</p>
      {linked.length === 0 && <p className="muted">No linked cards.</p>}
      <ul>
        {linked.map(entry => (
          <li key={entry.id}>
            {entry.title} <span className="badge badge-type">{entry.type}</span>{" "}
            <button type="button" aria-label={`Remove link to ${entry.title}`}
              onClick={() => onChange((card.linkedCardIds ?? []).filter(id => id !== entry.id))}>✕</button>
          </li>
        ))}
      </ul>
      {!adding && <button type="button" onClick={() => setAdding(true)}>Add link</button>}
      {adding && <Field label="Add link">
        <select value="" onChange={event => {
          if (event.target.value) onChange([...(card.linkedCardIds ?? []), event.target.value]);
          setAdding(false);
        }}>
          <option value="">Choose a card…</option>
          {available.map(entry => <option key={entry.id} value={entry.id}>{entry.title} ({entry.type})</option>)}
        </select>
      </Field>}
      {linkedFrom.length > 0 && <p className="muted">Linked from: {linkedFrom.map(entry => entry.title).join(", ")}</p>}
    </fieldset>
  );
}
