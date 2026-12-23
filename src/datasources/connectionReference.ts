export const connectionReference = (connection: {
  id?: string | number;
  revision?: string;
}): string | { id: string; revision: string } =>
  connection.revision
    ? { id: String(connection.id), revision: connection.revision }
    : String(connection.id);
