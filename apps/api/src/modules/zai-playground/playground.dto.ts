import { IsObject, IsString, Matches, MaxLength } from 'class-validator';

/** One call of the test console: which operation, and the values typed in for its fields. */
export class RunPlaygroundDto {
  @IsString()
  @Matches(/^[a-z0-9-]+$/, { message: 'operationId is the id of a listed operation' })
  @MaxLength(60)
  operationId!: string;

  /** Field name to what was typed. Checked against the operation's own fields by the service. */
  @IsObject()
  values!: Record<string, unknown>;
}
