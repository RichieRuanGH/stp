export class PermissionResponse {
  readonly code!: string;
  readonly group!: string;
  readonly name!: string;
  readonly description!: string;
}

export class RoleResponse {
  readonly roleId!: string;
  readonly code!: string;
  readonly name!: string;
  readonly description!: string;
  /** Built-in roles cannot be deleted or renamed. */
  readonly builtin!: boolean;
  readonly permissions!: string[];
  /** How many users hold it. */
  readonly users!: number;
}

export class RoleListResponse {
  readonly rows!: RoleResponse[];
}

export class PermissionListResponse {
  readonly rows!: PermissionResponse[];
}
