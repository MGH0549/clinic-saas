import ts from 'typescript-eslint'
export default [{files:['**/*.ts'],languageOptions:{parser:ts.parser},plugins:{'@typescript-eslint':ts.plugin},rules:{'@typescript-eslint/no-explicit-any':'error','@typescript-eslint/no-unused-vars':['error',{argsIgnorePattern:'^_'}],'no-restricted-imports':['error',{patterns:['**/core/*/*','!**/core/*/index.ts']}]} }]
