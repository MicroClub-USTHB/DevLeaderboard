// Node refuses header values with characters outside Latin-1 (and control
// characters), so a value built from user input, such as a search in Arabic,
// would make `res.set` throw.
const UNSAFE = /[^\x20-\x24\x26-\x7e]/gu;

/**
 * Percent-encodes the UTF-8 bytes of every character outside printable ASCII,
 * and `%` itself so that two different valid Unicode strings never encode to
 * the same one (a lone surrogate encodes as U+FFFD, like the replacement
 * character itself).
 */
export const toHeaderValue = (value: string): string =>
    value.replace(UNSAFE, (char) =>
        Buffer.from(char, "utf8")
            .toString("hex")
            .toUpperCase()
            .replace(/../g, "%$&"),
    );
