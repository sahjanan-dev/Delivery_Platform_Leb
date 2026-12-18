import { AppException } from "./app-exception";

// 410 — the record existed but can't be used any more (e.g. an order form link that has expired)
export class GoneException extends AppException {
  constructor(message = "This is no longer available", code = "GONE") {
    super(410, code, message);
  }
}
