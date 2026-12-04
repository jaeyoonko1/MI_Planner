// Which top-level trees the sidebar draws (V-067). Hiding the system trees is a view setting only:
// paths, data, the page URLs and the shortcuts that reach those pages stay exactly as they are.
export function visibleRoots(nodes, systemRoots, hideSystem) {
  return hideSystem ? nodes.filter((node) => !systemRoots.includes(node.path)) : nodes;
}

// A missing system tree is offered as a ghost row to create it; with the system trees hidden there is nothing to offer.
export function ghostRoots(nodes, systemRoots, hideSystem) {
  if (hideSystem) return [];
  const have = new Set(nodes.map((node) => node.path));
  return systemRoots.filter((title) => !have.has(title));
}
