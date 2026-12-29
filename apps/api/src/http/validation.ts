import { Effect, Schema, type SchemaAST } from "effect";
import { ValidationError } from "../errors";

export const decodeRequest =
  <S extends Schema.Constraint>(schema: S, options?: SchemaAST.ParseOptions) =>
  (input: unknown): Effect.Effect<S["Type"], ValidationError, S["DecodingServices"]> =>
    Schema.decodeUnknownEffect(
      schema,
      options,
    )(input).pipe(Effect.mapError((error) => new ValidationError({ message: error.message })));
