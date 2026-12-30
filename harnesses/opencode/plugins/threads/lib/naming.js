import crypto from "node:crypto"

// New threads share one random suffix between their branch and their worktree folder.
export const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789"
export const SUFFIX_LENGTH = 4
export const MAX_TRIES = 20

export const randomSuffix = () =>
  Array.from({ length: SUFFIX_LENGTH }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join("")

export const branchFor = (key, suffix) => `thread/${key}-${suffix}`
export const folderFor = (key, suffix) => `${key}-${suffix}`
