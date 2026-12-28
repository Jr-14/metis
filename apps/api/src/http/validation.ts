import { Effect, Schema } from "effect";
import { ValidationError } from "../errors";

export const decodeRequest =
  <S extends Schema.Constraint>(schema: S) =>
  (input: unknown): Effect.Effect<S["Type"], ValidationError, S["DecodingServices"]> =>
    Schema.decodeUnknownEffect(schema)(input).pipe(
      Effect.mapError((error) => new ValidationError({ message: error.message })),
    );
