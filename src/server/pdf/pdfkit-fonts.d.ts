/** pdfkit ≥ 0.18 ships its built-in font metrics as modules; @types/pdfkit does not declare them. */
declare module "pdfkit/standard-fonts/Helvetica" {
  const font: { name: string };
  export default font;
}
declare module "pdfkit/standard-fonts/HelveticaBold" {
  const font: { name: string };
  export default font;
}
