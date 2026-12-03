/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { CommaListInput, JsonTextarea, NumberInput } from "./shared";

afterEach(cleanup);

function NumberHarness({ onSave }: { onSave: (value: number) => void }) {
  const [value, setValue] = useState(5);
  return <NumberInput value={value} onChange={(next) => { setValue(next); onSave(next); }} />;
}

it("lets a number box go blank while typing, then restores the saved value on leaving", async () => {
  const user = userEvent.setup(), onSave = vi.fn();
  render(<NumberHarness onSave={onSave} />);
  const box = screen.getByRole("spinbutton");
  await user.clear(box);
  expect(box).toHaveValue(null);
  expect(onSave).not.toHaveBeenCalled();
  await user.type(box, "12");
  expect(box).toHaveValue(12);
  expect(onSave).toHaveBeenLastCalledWith(12);
  await user.clear(box);
  await user.tab();
  expect(box).toHaveValue(12);
});

function ListHarness({ onSave }: { onSave: (values: string[]) => void }) {
  const [values, setValues] = useState<string[]>([]);
  return <CommaListInput values={values} onChange={(next) => { setValues(next); onSave(next); }} />;
}

it("keeps commas and spaces while typing a comma list and tidies on leaving", async () => {
  const user = userEvent.setup(), onSave = vi.fn();
  render(<ListHarness onSave={onSave} />);
  const box = screen.getByRole("textbox");
  await user.type(box, "dragon, castle,  ");
  expect(box).toHaveValue("dragon, castle,  ");
  expect(onSave).toHaveBeenLastCalledWith(["dragon", "castle"]);
  await user.tab();
  expect(box).toHaveValue("dragon, castle");
});

it("saves JSON as soon as it is valid and shows a visible error when it is not", async () => {
  const user = userEvent.setup(), onValidChange = vi.fn();
  render(<JsonTextarea value={[] as string[]} onValidChange={onValidChange} />);
  const box = screen.getByRole("textbox");
  await user.clear(box);
  await user.paste("[“x”]");
  expect(screen.getByRole("alert")).toHaveTextContent(/curly quotes/);
  expect(onValidChange).not.toHaveBeenCalled();
  await user.clear(box);
  await user.paste('["x"]');
  expect(screen.queryByRole("alert")).toBeNull();
  expect(onValidChange).toHaveBeenLastCalledWith(["x"]);
});
