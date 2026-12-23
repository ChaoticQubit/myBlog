/** An attribute that travels through the clipboard as `data-<name>`. */
export function data(name: string, attribute: string, fallback: unknown = null, shape?: RegExp) {
  return {
    default: fallback,
    parseHTML: (element: HTMLElement) => {
      const value = element.getAttribute(`data-${name}`);
      return value === null || !shape || shape.test(value) ? value : fallback;
    },
    renderHTML: (attributes: Record<string, unknown>) =>
      attributes[attribute] === null ? {} : { [`data-${name}`]: attributes[attribute] },
  };
}
