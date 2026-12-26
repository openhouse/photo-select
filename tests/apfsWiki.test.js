import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const graph = JSON.parse(readFileSync(new URL('../wiki/graph.json', import.meta.url), 'utf8'));
const rfc = 'photo-select-rfc-0015';
const method = 'photo-select-apfs-clone-verification';

function expectEdge(from, type, to, layer) {
  expect(graph.edges).toContainEqual(expect.objectContaining({ from, type, to, layer }));
}

describe('APFS implementation graph', () => {
  it('makes the implemented repair and its verification method reachable together', () => {
    expectEdge(graph.rootId, 'related_to', rfc, 'semantic');
    expectEdge(graph.rootId, 'uses_method', method, 'semantic');
    expectEdge(rfc, 'uses_method', method, 'semantic');
    expectEdge(method, 'related_to', rfc, 'semantic');
  });

  it('links the companion proposal and distinguishes it from the evidence for copy behavior', () => {
    expectEdge(rfc, 'related_to', 'source.photo-filter-rfc-0009', 'semantic');
    expectEdge(rfc, 'uses_source', 'source.photo-select-native-clone', 'evidence');
    expectEdge(method, 'uses_source', 'source.apfs-workflow-observation', 'evidence');
    expectEdge(method, 'uses_source', 'source.apfs-continuation-eval', 'evidence');
    expectEdge(method, 'uses_source', 'source.apfs-interruption-rehearsal', 'evidence');
    expectEdge(method, 'uses_source', 'source.apfs-filter-continuation', 'evidence');
    expectEdge(method, 'uses_source', 'source.apfs-library-adoption', 'evidence');
    expectEdge(method, 'uses_source', 'source.apfs-keeper-coverage-eval', 'evidence');
    expectEdge(method, 'uses_source', 'source.apfs-closing-survey', 'evidence');
    expectEdge(method, 'uses_source', 'source.apfs-indexed-archive-registration', 'evidence');
    expectEdge(method, 'uses_source', 'source.apfs-album-chain-accounting', 'evidence');
    const adoption = JSON.parse(readFileSync(new URL('../evals/reports/apfs-library-adoption.json', import.meta.url)));
    expect(adoption).toMatchObject({keeperReadDatesPreserved:true, keeperQuarantineInherited:true, laterReadAdvancedOnlyAccessDate:true});
    expect(JSON.parse(readFileSync(new URL('../evals/reports/apfs-materialization.json', import.meta.url))).status).toBe('pass');
    expectEdge(method, 'uses_source', 'source.apple-clonefile', 'evidence');
    expectEdge(method, 'uses_source', 'source.node-file-copy-constants', 'evidence');
  });
});
