/** Same wait behavior as before; the caller may request up to five minutes. */
export const maxTerminalWaitMs = 300_000
export const terminalWaitOverheadMs = 15_000

export function terminalWaitMs(value:unknown,fallback:number):number {
  if(value===undefined)return fallback
  if(typeof value!=='number'||!Number.isInteger(value)||value<0)
    throw new Error('waitMs must be a nonnegative integer in milliseconds. It waits for output, not process completion; values above 300000 are capped.')
  return Math.min(value,maxTerminalWaitMs)
}
