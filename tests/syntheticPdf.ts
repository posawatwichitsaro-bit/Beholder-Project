/**
 * A small made-up PDF with form fields named like a D&D Beyond export, one page per set of fields.
 * Tests use this instead of anyone's real character sheet.
 */
export function syntheticPdf(pages: Record<string, string>[]): Buffer {
  const text = (value: string) => '<FEFF' + [...Buffer.from(value, 'utf16le').swap16()].map(byte => byte.toString(16).padStart(2, '0')).join('') + '>'
  const objects: string[] = ['', '']
  const add = (body: string) => objects.push(body)
  const fields: number[] = []
  const kids = pages.map(page => {
    const widgets = Object.entries(page).map(([name, value], index) => {
      const y = 760 - (index % 60) * 12
      const id = add(`<< /Type /Annot /Subtype /Widget /FT /Tx /T ${text(name)} /V ${text(value)} /DA (/Helv 8 Tf 0 g) /F 4 /Rect [40 ${y} 240 ${y + 10}] >>`)
      fields.push(id)
      return id
    })
    return add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [${widgets.map(id => id + ' 0 R').join(' ')}] >>`)
  })
  objects[0] = `<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [${fields.map(id => id + ' 0 R').join(' ')}] /DR << /Font << /Helv << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >> >>`
  objects[1] = `<< /Type /Pages /Count ${kids.length} /Kids [${kids.map(id => id + ' 0 R').join(' ')}] >>`
  let file = '%PDF-1.7\n'
  const offsets = objects.map((body, index) => {
    const at = file.length
    file += `${index + 1} 0 obj\n${body}\nendobj\n`
    return at
  })
  const start = file.length
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map(at => String(at).padStart(10, '0') + ' 00000 n \n').join('')
  return Buffer.from(file + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`, 'latin1')
}
