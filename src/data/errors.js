const CODES = ['auth', 'forbidden', 'conflict', 'network', 'timeout', 'quota', 'bad'];

export class StoreError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'StoreError';
    this.code = CODES.includes(code) ? code : 'bad';
  }
}
