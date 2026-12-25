/** Shows <i>, <b> and <u> from subtitle files. Everything else stays plain text, so nothing can be injected. */
export function renderMarkup(text) {
  const root = []
  const stack = [{ tag: null, children: root }]
  for (const part of text.split(/(<\/?[a-z][^>]*>)/i)) {
    const tag = part.match(/^<(\/?)([a-z]+)[^>]*>$/i)
    if (!tag) {
      if (part) stack.at(-1).children.push(part)
      continue
    }
    const name = tag[2].toLowerCase()
    if (!['i', 'b', 'u'].includes(name)) continue
    if (!tag[1]) {
      const node = { tag: name, children: [] }
      stack.at(-1).children.push(node)
      stack.push(node)
    } else if (stack.at(-1).tag === name) stack.pop()
  }
  const draw = (children) =>
    children.map((c, i) => {
      if (typeof c === 'string') return c
      const Tag = c.tag
      return <Tag key={i}>{draw(c.children)}</Tag>
    })
  return draw(root)
}
