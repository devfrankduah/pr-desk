/** True only when A and B are the same type, `any` and optional marks included. */
export type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;

export type IsAny<T> = 0 extends 1 & T ? true : false;

/** Fails to compile unless its argument is exactly `true`. */
export type Expect<T extends true> = T;

/**
 * For a result whose type is lost today, though it could be known. Passes with
 * today's type and once llm-exe infers the right one, but with nothing else.
 */
export type ForNow<Got, Today, Wanted> =
  Equal<Got, Today> extends true ? true : Equal<Got, Wanted>;
