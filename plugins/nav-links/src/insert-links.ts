/**
 * Insert links into items at a configured position: 'start', 'end',
 * 'before:<item id>' or 'after:<item id>'. Links whose target item is missing
 * go at the end; any other position inserts nothing.
 */
export function insertLinks<T extends { id: string }>(items: T[], links: T[], position: string): void {
  if (position === 'start') {
    items.unshift(...links)
  } else if (position === 'end') {
    items.push(...links)
  } else if (position.startsWith('before:')) {
    const targetId = position.replace('before:', '')
    const index = items.findIndex((item) => item.id === targetId)
    if (index >= 0) {
      items.splice(index, 0, ...links)
    } else {
      items.push(...links)
    }
  } else if (position.startsWith('after:')) {
    const targetId = position.replace('after:', '')
    const index = items.findIndex((item) => item.id === targetId)
    if (index >= 0) {
      items.splice(index + 1, 0, ...links)
    } else {
      items.push(...links)
    }
  }
}
