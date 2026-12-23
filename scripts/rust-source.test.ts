import { describe, expect, it } from 'vite-plus/test'

import { sameCode } from './rust-source.ts'

describe('sameCode', () => {
	it.each([
		['a comment', 'fn a() {}', '// why\nfn a() { /* nothing /* yet */ */ }'],
		['the words of a doc comment', '/// Old.\nfn a() {}', '/// New,\n/// longer.\nfn a() {}'],
		['line breaks', 'a.b(c, "d").e()', 'a\n\t.b(\n\t\tc,\n\t\t"d"\n\t)\n\t.e()'],
	])('ignores %s', (_, before, after) => {
		expect(sameCode(before, after)).toBe(true)
	})

	it.each([
		['a changed string', 'a("b")', 'a("c")'],
		['spaces inside a string', 'a("b c")', 'a("b  c")'],
		['a comment marker inside a string', 'a("// b")', 'a("// c")'],
		['a changed raw string', 'a(r#"b " // c"#)', 'a(r#"b " // d"#)'],
		['a changed character beside a lifetime', "a::<'b>('c')", "a::<'b>('d')"],
		['code moved into a comment', 'a(); b();', 'a(); // b();'],
		['words that joined', 'let mut a = b', 'letmut a = b'],
		['operators that joined', 'a & &b', 'a && b'],
		['a one-element tuple', '(a,)', '(a)'],
		['a comment made a doc comment', '{\n// b\na }', '{\n/// b\na }'],
	])('sees %s', (_, before, after) => {
		expect(sameCode(before, after)).toBe(false)
	})
})
