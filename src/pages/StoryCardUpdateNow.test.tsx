/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { createDefaultAdventure, makeStoryCard } from "../state/defaults";
import { StoryCardsPage } from "./StoryCardsPage";

it("shows Update Now only on Lore and Relationship cards and reports the outcome", async () => {
  const user = userEvent.setup();
  const adventure = createDefaultAdventure("Update Now");
  adventure.storyCards = [
    makeStoryCard({ id: "a", type: "character", title: "Alice", content: "" }),
    makeStoryCard({ id: "b", type: "character", title: "Brian", content: "" }),
    makeStoryCard({ id: "lore", type: "lore", title: "The Harbor Fire", content: "The harbor burned." }),
    makeStoryCard({ id: "rel", type: "relationship", title: "Alice + Brian", content: "", keys: [], relationship: { characterIds: ["a", "b"] } }),
  ];
  const onUpdateCardNow = vi.fn().mockResolvedValueOnce("applied").mockResolvedValueOnce("pending");
  render(<StoryCardsPage adventure={adventure} dispatch={vi.fn()} onUpdateCardNow={onUpdateCardNow} />);
  const buttons = screen.getAllByRole("button", { name: "Update Now", hidden: true });
  expect(buttons).toHaveLength(2);
  await user.click(buttons[0]);
  expect(await screen.findByText("Card updated.")).toBeInTheDocument();
  await user.click(buttons[1]);
  expect(await screen.findByText("Update waiting in Memory Suggestions for your approval.")).toBeInTheDocument();
  expect(onUpdateCardNow.mock.calls.map(([card]) => card.id).sort()).toEqual(["lore", "rel"]);
});
