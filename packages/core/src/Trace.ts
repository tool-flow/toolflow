import { v4 as uuidv4 } from "uuid";

export function createTraceId(): string {
  return uuidv4();
}
