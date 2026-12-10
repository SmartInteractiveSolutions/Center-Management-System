// JsBarcode's own typings cover only its DOM API; this is the Code 128 encoder used on its own.
declare module "jsbarcode/bin/barcodes/CODE128/index.js" {
  export class CODE128 {
    constructor(data: string, options: object);
    valid(): boolean;
    encode(): { data: string; text: string };
  }
}
