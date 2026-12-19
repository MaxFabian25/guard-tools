import { Schema } from "effect";

/** Reads what another program wrote. Unknown fields are skipped, because both agents add some in every other version. */
export const decode = <A>(schema: Schema.ConstraintDecoder<A>) =>
  // oxlint-disable-next-line anti-slop/require-excess-property-error -- the comment above says why
  Schema.decodeUnknownOption(schema);
