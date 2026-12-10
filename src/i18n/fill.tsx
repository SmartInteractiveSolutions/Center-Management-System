import { Fragment, type ReactNode } from "react";

/**
 * Fills `{name}` tokens with nodes, so user data can sit inside `<bdi>` within translated
 * text. Unknown tokens are left as they are.
 */
export function fill(template: string, vars: Record<string, ReactNode>): ReactNode {
  return template.split(/(\{\w+\})/).map((part, i) => {
    const name = /^\{(\w+)\}$/.exec(part)?.[1];
    return <Fragment key={i}>{name !== undefined && Object.hasOwn(vars, name) ? vars[name] : part}</Fragment>;
  });
}
