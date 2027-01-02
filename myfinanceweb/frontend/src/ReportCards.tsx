import Dashboard from "./Dashboard";
import Contributions from "./Contributions";
import { useEffect, useLayoutEffect, useReducer, useRef } from "react";
import type { Filters } from "./domain/logic";
import type { AppState } from "./App";

type Props = {
  state: AppState;
  onFilter: (filters: Filters) => void;
  update: (values: Partial<AppState>) => void;
  contributions?: boolean;
  children?: React.ReactNode;
};

export default function ReportCards({ state, onFilter, update, children, contributions: isContributions }: Props) {
  const [, refreshTheme] = useReducer((revision: number) => revision + 1, 0);
  useEffect(() => {
    const scheme = matchMedia("(prefers-color-scheme: dark)");
    scheme.addEventListener("change", refreshTheme);
    return () => scheme.removeEventListener("change", refreshTheme);
  }, []);

  const root = useRef<HTMLDivElement>(null);
  const close = useRef<(restoreFocus?: boolean) => void>(() => {});
  useLayoutEffect(() => close.current(false), [state.allRows]);

  useEffect(() => {
    const node = root.current!;
    let expanded: HTMLElement | null = null;
    let inertNodes: HTMLElement[] = [];
    const collapse = (restoreFocus = true) => {
      if (!expanded) return;
      const card = expanded;
      const button = card.querySelector<HTMLButtonElement>(".card-expand")!;
      expanded = null;
      for (const sibling of inertNodes) sibling.inert = false;
      inertNodes = [];
      card.classList.remove("is-expanded");
      card.removeAttribute("role");
      card.removeAttribute("aria-modal");
      document.body.classList.remove("has-expanded-card");
      card.scrollTop = 0;
      button.textContent = "Expand";
      button.setAttribute("aria-expanded", "false");
      button.setAttribute("aria-label", `Expand ${document.getElementById(card.getAttribute("aria-labelledby") ?? "")?.textContent || "card"}`);
      if (restoreFocus) button.focus({ preventScroll: true });
    };
    close.current = collapse;
    const onClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      const card = target.closest<HTMLElement>("section.card");
      const button = card?.querySelector<HTMLButtonElement>(".card-expand");
      if (!card || !button) return;
      if (!button.contains(target) && (expanded === card || target.closest("button, a, input, select, textarea, label, .editor, .choices"))) return;
      if (expanded === card) { collapse(); return; }
      collapse();
      for (let current: HTMLElement = card; current !== document.body; current = current.parentElement!) {
        for (const sibling of Array.from(current.parentElement!.children)) {
          if (sibling !== current && sibling instanceof HTMLElement && !sibling.inert) {
            sibling.inert = true;
            inertNodes.push(sibling);
          }
        }
      }
      expanded = card;
      card.classList.add("is-expanded");
      card.setAttribute("role", "dialog");
      card.setAttribute("aria-modal", "true");
      document.body.classList.add("has-expanded-card");
      card.scrollTop = 0;
      button.textContent = "Close";
      button.setAttribute("aria-expanded", "true");
      button.setAttribute("aria-label", `Close ${document.getElementById(card.getAttribute("aria-labelledby") ?? "")?.textContent || "card"}`);
      button.focus({ preventScroll: true });
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && expanded && !expanded.querySelector(".editor")) { event.preventDefault(); collapse(); }
    };
    node.addEventListener("click", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      collapse();
      close.current = () => {};
      node.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [isContributions, state.book]);

  return <div ref={root}>
    {isContributions
      ? <Contributions state={state} update={update} />
      : <Dashboard state={state} update={update} onFilter={filters => {
          close.current();
          onFilter(filters);
        }} />}
    {children}
  </div>;
}
