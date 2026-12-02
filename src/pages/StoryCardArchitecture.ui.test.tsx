/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useReducer } from "react";
import { afterEach, expect, it } from "vitest";
import { createDefaultAdventure, makeStoryCard } from "../state/defaults";
import { adventureReducer } from "../state/adventureReducer";
import { StoryCardsPage } from "./StoryCardsPage";

afterEach(cleanup);

function Editor() {
  const initial = createDefaultAdventure();
  initial.storyCards = [makeStoryCard({ id: "lore", title: "The Ministry negotiations", type: "lore", content: "The official demands access.", keys: ["research access"] })];
  const [adventure, dispatch] = useReducer(adventureReducer, initial);
  return <><StoryCardsPage adventure={adventure} dispatch={dispatch} /><output data-testid="saved">{JSON.stringify(adventure)}</output></>;
}

it("offers six types and edits Lore knowledge while dates stay read-only", async () => {
  const user = userEvent.setup();
  render(<Editor />);
  expect(screen.queryByLabelText("Current story time", { exact: true })).not.toBeInTheDocument();
  await user.click(document.querySelector(".story-card-editor-item > summary")!);
  const type = screen.getByLabelText("Type", { exact: true });
  expect(within(type).getAllByRole("option").map(option => (option as HTMLOptionElement).value)).toEqual(["character", "location", "faction", "object", "custom", "lore"]);
  expect(screen.queryByLabelText("Core Facts")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Current Facts")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Recent Developments")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Occurred at", { exact: true })).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Last meaningful change", { exact: true })).not.toBeInTheDocument();
  await user.selectOptions(screen.getByLabelText("Lore status"), "unresolved");
  await user.type(screen.getByLabelText("Known to (private knowledge)"), "Seth, Draconia");
  await user.tab();
  const saved = JSON.parse(screen.getByTestId("saved").textContent!);
  expect(saved.storyClock.current.date).toBe("2000-01-01");
  expect(saved.storyCards[0].lore).toMatchObject({ status: "unresolved", knownTo: ["Seth", "Draconia"] });
});


it("explains relevance selection without per-card scheduling and keeps context controls editable", async () => {
  const user = userEvent.setup();
  render(<Editor />);
  await user.click(document.querySelector(".story-card-editor-item > summary")!);
  await user.click(screen.getByText("Context, automation, and ordering", { selector: "summary" }));
  expect(screen.getByRole("heading", { name: "Automatic Memory Eligibility" })).toBeVisible();
  expect(screen.getByText("Per-card update interval: Not configurable.")).toBeVisible();
  expect(screen.getByText("Per-card automatic update switch: Not available in the current evaluator.")).toBeVisible();
  expect(screen.getByText(/up to eight candidate cards/)).toBeVisible();
  expect(screen.queryByLabelText(/auto.?update|automatic.*update|cooldown/i)).not.toBeInTheDocument();
  const initial = JSON.parse(screen.getByTestId("saved").textContent!);
  await user.click(screen.getByLabelText("Pinned (included even without a trigger match)"));
  await user.click(screen.getByLabelText("Protected (cannot be dropped by token truncation)"));
  await user.click(screen.getByLabelText("Active", { exact: true }));
  await user.selectOptions(screen.getByLabelText("Inclusion Policy"), "always");
  fireEvent.change(screen.getByLabelText("Priority (higher = loaded first)"), { target: { value: "73" } });
  fireEvent.change(screen.getByLabelText("Token Budget (0 = default ~200; caps live content, older facts archive)"), { target: { value: "430" } });
  const saved = JSON.parse(screen.getByTestId("saved").textContent!);
  expect(saved.storyCards[0]).toMatchObject({ pinned: true, protected: true, active: false, inclusionPolicy: "always", priority: 73, tokenBudget: 430 });
  expect(saved.storyCards[0].autoUpdate).toEqual(initial.storyCards[0].autoUpdate);
  expect(saved.storyCards[0].autoUpdateCooldownTurns).toEqual(initial.storyCards[0].autoUpdateCooldownTurns);
});


it("has no competing current clock on Story Cards", () => {
  render(<Editor />);
  expect(screen.queryByLabelText("Current story time", { exact: true })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Apply Story Date" })).not.toBeInTheDocument();
});

import { StoryClockEditor } from "./StoryCardChronology";
import { vi } from "vitest";

it("keeps clock drafts local, validates exact dates, applies once, and synchronizes external changes", () => {
  const adventure = createDefaultAdventure(); const dispatch = vi.fn();
  const view = render(<StoryClockEditor adventure={adventure} dispatch={dispatch} inline />);
  expect(screen.getByRole("heading", { name: /Current Story Date: 2000-01-01.*assumed/ })).toBeVisible();
  const apply = screen.getByRole("button", { name: "Apply Story Date" });
  expect(apply).toBeDisabled();
  const input = screen.getByLabelText("Current story time", { exact: true });
  for (const value of ["2001-09-", "February 30, 2001", "2001-02-29", "2001-09-31"]) {
    fireEvent.change(input, { target: { value } });
    expect(dispatch).not.toHaveBeenCalled();
    if (value !== "2001-09-") expect(apply).toBeDisabled();
  }
  fireEvent.change(input, { target: { value: "September 8, 2001" } });
  expect(dispatch).not.toHaveBeenCalled(); expect(apply).toBeEnabled();
  fireEvent.click(apply);
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(dispatch).toHaveBeenCalledWith({ type: "SET_STORY_CLOCK", clock: { current: { text: "September 8, 2001", date: "2001-09-08", precision: "day" } } });
  const saved = adventureReducer(adventure, dispatch.mock.calls[0][0]);
  view.rerender(<StoryClockEditor adventure={saved} dispatch={dispatch} inline />);
  expect(apply).toBeDisabled();
  expect(screen.getByRole("heading", { name: "Current Story Date: September 8, 2001 (Saturday)" })).toBeVisible();
  const external = adventureReducer(saved, { type: "ADD_MESSAGE", role: "assistant", content: "The next morning" });
  view.rerender(<StoryClockEditor adventure={external} dispatch={dispatch} inline />);
  expect(input).toHaveValue("2001-09-09");
  expect(screen.getByRole("heading", { name: "Current Story Date: 2001-09-09 (Sunday)" })).toBeVisible();
  expect(dispatch).toHaveBeenCalledTimes(1);
});

it.each(["Third Frost, Year of the Raven", "around midwinter", "three days before the coronation"])("preserves textual story calendars: %s", text => {
  const adventure = createDefaultAdventure(); const dispatch = vi.fn();
  adventure.storyClock!.pendingReference = "Several days later";
  render(<StoryClockEditor adventure={adventure} dispatch={dispatch} inline />);
  expect(screen.getByRole("alert")).toHaveTextContent("Unresolved time passage");
  fireEvent.change(screen.getByLabelText("Current story time", { exact: true }), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Apply Story Date" }));
  expect(dispatch.mock.calls[0][0].clock.current).toMatchObject({ text });
  expect(dispatch.mock.calls[0][0].clock.current.date).toBeUndefined();
});


it.each([
  ["2001-09-08", "Saturday"], ["2001-09-09", "Sunday"], ["2001-09-10", "Monday"],
  ["2001-09-11", "Tuesday"], ["2001-09-12", "Wednesday"], ["2001-09-13", "Thursday"],
  ["2001-09-14", "Friday"], ["2000-02-29", "Tuesday"],
])("shows the Gregorian weekday for %s without changing the saved clock", (date, weekday) => {
  const adventure = createDefaultAdventure(); const dispatch = vi.fn();
  adventure.storyClock = { origin: "established", current: { text: date, date, precision: "day" } };
  const before = JSON.stringify(adventure);
  render(<StoryClockEditor adventure={adventure} dispatch={dispatch} inline />);
  expect(screen.getByRole("heading", { name: `Current Story Date: ${date} (${weekday})` })).toBeVisible();
  expect(screen.getByLabelText("Current story time", { exact: true })).toHaveValue(date);
  expect(JSON.stringify(adventure)).toBe(before);
  expect(dispatch).not.toHaveBeenCalled();
});

import type { AuditRecommendation } from "../memory/storyCardAudit";

const cleanupRecommendation = (patch: Partial<AuditRecommendation> = {}): AuditRecommendation => ({
  id: "cleanup", action: "edit", source: "llm", cardId: "lore", title: "Archive history", rationale: "Review this content",
  suggestedContent: "The sealed archive opened.", suggestedKeys: ["archive"], suggestedType: "lore", suggestedMemoryMode: "static",
  decision: "pending", editedContent: "The sealed archive opened.", editedKeys: "archive", ...patch,
});
function CleanupReview({ recommendation }: { recommendation: AuditRecommendation }) {
  const a = createDefaultAdventure();
  a.storyCards = [makeStoryCard({ id: "lore", type: "lore", title: "Archive history", content: "Original history.", protected: true })];
  const [adventure, dispatch] = useReducer(adventureReducer, a);
  return <><StoryCardsPage adventure={adventure} dispatch={dispatch} onAuditStoryCards={async () => [recommendation]} /><output data-testid="cleanup-state">{JSON.stringify(adventure)}</output></>;
}
it("reconsiders a rejected recommendation and updates its protected target", async () => {
  render(<CleanupReview recommendation={cleanupRecommendation()} />); const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Clean Up Cards" }));
  await user.click(await screen.findByRole("button", { name: "Reject" }));
  expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Approve" }));
  expect(JSON.parse(screen.getByTestId("cleanup-state").textContent!).storyCards[0].content).toBe("The sealed archive opened.");
  expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
});
it("preserves an unapplyable recommendation and explains the missing target", async () => {
  render(<CleanupReview recommendation={cleanupRecommendation({ cardId: "missing", decision: "rejected" })} />);
  const user = userEvent.setup(); await user.click(screen.getByRole("button", { name: "Clean Up Cards" }));
  await user.click(await screen.findByRole("button", { name: "Approve" }));
  expect(screen.getByRole("alert")).toHaveTextContent("destination card is missing");
  expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
  expect(JSON.parse(screen.getByTestId("cleanup-state").textContent!).storyCards[0].content).toBe("Original history.");
});
it("requires confirmation before applying a deletion recommendation", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  try {
    render(<CleanupReview recommendation={cleanupRecommendation({ action: "delete" })} />);
    const user = userEvent.setup(); await user.click(screen.getByRole("button", { name: "Clean Up Cards" }));
    await user.click(await screen.findByRole("button", { name: "Approve" }));
    expect(confirm).toHaveBeenCalledOnce();
    expect(JSON.parse(screen.getByTestId("cleanup-state").textContent!).storyCards).toHaveLength(1);
  } finally { confirm.mockRestore(); }
});

it.each(["character", "location", "object", "relationship", "custom"] as const)(
  "offers autonomous authorization without changing context controls for %s", async type => {
    const a = createDefaultAdventure();
    const card = makeStoryCard({ title: "Eastern Annex", content: "The annex stays closed.", type, keys: ["shutters"] });
    a.storyCards = [card];
    function Harness() {
      const [adventure, dispatch] = useReducer(adventureReducer, a);
      return <><StoryCardsPage adventure={adventure} dispatch={dispatch} /><output data-testid="subject">{JSON.stringify(adventure.storyCards[0])}</output></>;
    }
    render(<Harness />);
    const user = userEvent.setup();
    await user.click(document.querySelector(".story-card-editor-item > summary")!);
    expect(screen.queryByText("Autonomous Subject")).not.toBeInTheDocument();
    const toggle = screen.getByRole("checkbox", { name: "Autonomous World Development" });
    expect(toggle).toBeVisible();
    await user.click(toggle);
    expect(screen.getByText("Autonomous Subject")).toBeVisible();
    const saved = JSON.parse(screen.getByTestId("subject").textContent!);
    expect(saved).toEqual(JSON.parse(JSON.stringify({ ...card, updatedAt: saved.updatedAt, autonomousDevelopment: true })));
  },
);

it("labels autonomous Lore separately and displays a missing subject ID", async () => {
  const { a, proposal } = await (await import("../test/autonomousLore")).autonomousLoreFixture();
  a.storyCards = [makeStoryCard({ title: proposal.title, content: proposal.content, type: "lore", lore: proposal.lore, autonomousDevelopment: true })];
  render(<StoryCardsPage adventure={a} dispatch={vi.fn()} />);
  expect(screen.getByText("Autonomous Lore", { exact: true })).toBeVisible();
  expect(screen.queryByText("Autonomous Subject")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Autonomous World Development")).not.toBeInTheDocument();
  expect(screen.getByText(/custom \(subject card missing\)/)).toBeInTheDocument();
});