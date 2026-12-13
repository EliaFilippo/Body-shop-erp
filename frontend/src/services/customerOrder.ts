const customerNameOrder = new Intl.Collator('it-IT', { sensitivity: 'base', numeric: true })

export function compareCustomerNames(a: { name: string }, b: { name: string }): number {
  return customerNameOrder.compare(a.name.trim(), b.name.trim())
}
