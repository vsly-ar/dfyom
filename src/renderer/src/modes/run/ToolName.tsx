// Hardening DF216: the current (expected) tool's name in bold wherever Run names it in running
// text (the Run group's lines, the tool-change dialog, the setup-change prompt's tools): the
// message keeps its wording and its text; the name inside it becomes `<strong>`.
// Doc: docs/modes/run.md#the-expected-tool-in-bold-df216

/** `text` with the first occurrence of the tool `name` in bold; `text` as is without it. */
export function withToolName(text: string, name: string | undefined): React.ReactNode {
  if (name === undefined || name === '') return text
  const at = text.indexOf(name)
  if (at < 0) return text
  return (
    <>
      {text.slice(0, at)}
      <strong data-tool-name="">{name}</strong>
      {text.slice(at + name.length)}
    </>
  )
}
