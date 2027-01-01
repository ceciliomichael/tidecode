import type { ModelMessage } from 'ai'
import { codeModePrompt, codeModeToolDefinitions } from './codeModePrompt.ts'
import { builtinCatalogPreflight, preflightDescribeHint } from './builtinCatalog.ts'
import { estimateTokens } from './tokenEstimate.ts'

export function createContextSystemText(terminalEnabled=false, formattedPreflight?:readonly ModelMessage[]) {
  // UI preview and admitted request count the same canonical system payload.
  // The static compact listings are only for non-Electron development previews.
  return JSON.stringify({system: codeModePrompt, tools: codeModeToolDefinitions, preflight:formattedPreflight??builtinCatalogPreflight(terminalEnabled), ...(!formattedPreflight?{preflightHint:preflightDescribeHint}:{})})
}

/** Separate initial hidden preflight from system instructions and tool schemas. */
export function contextPrefixEstimate(terminalEnabled=false, formattedPreflight?:readonly ModelMessage[]) {
  const systemTokens=estimateTokens(JSON.stringify({system:codeModePrompt,tools:codeModeToolDefinitions}))
  const combined=estimateTokens(createContextSystemText(terminalEnabled,formattedPreflight))
  return {systemTokens,preflightTokens:combined-systemTokens}
}
