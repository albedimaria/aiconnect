// The decision order of tool approval, step by step: a tool not offered, the site's rules with the first match
// winning and their predicates read fail closed, a kind approved for the conversation, a read only tool, then each
// mode.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ToolCall, ToolDefinition } from '../types.ts';
import { approvalPolicyOf } from './approvalPolicy.ts';
import type { ApprovalMode, ApprovalPolicy, ApprovalRule } from './approvalPolicy.ts';
import { decideApproval, namesTool } from './decideApproval.ts';

const ORDER: ToolDefinition = { name: 'place_order', description: 'Order a book', inputSchema: { type: 'object' } };
const SEARCH: ToolDefinition = {
  name: 'search_books', description: 'Search', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true },
};
const call = (name: string, args: Record<string, unknown> = {}): ToolCall => ({ id: 'c1', name, arguments: args });

const decide = (policy: ApprovalPolicy, tool: ToolDefinition = ORDER, approved: string[] = [],
  args: Record<string, unknown> = {}) => decideApproval({
  call: call(tool.name, args), tool, policy, approvedKinds: new Set(approved),
});

test('a tool the model was not offered is refused in every mode, Trust included', () => {
  for (const mode of ['ask', 'auto', 'trust'] as const) {
    const question = { call: call('drop_tables'), tool: undefined, policy: { mode }, approvedKinds: new Set<string>() };
    const decision = decideApproval(question);
    assert.deepEqual(decision, { verdict: 'deny', reason: 'notOffered' });
  }
});

test('each mode settles a call nothing else settled: Ask shows a card, Auto asks the classifier, Trust runs it', () => {
  assert.deepEqual(decide({ mode: 'ask' }), { verdict: 'ask', reason: 'mode' });
  assert.deepEqual(decide({ mode: 'auto' }), { verdict: 'classify', reason: 'mode' });
  assert.deepEqual(decide({ mode: 'trust' }), { verdict: 'run', reason: 'mode' });
  assert.deepEqual(decide({}), { verdict: 'ask', reason: 'mode' }, 'Ask is the mode a policy leaves out');
});

test('a deny rule refuses the call even in Trust, and an ask rule shows a card even in Auto and Trust', () => {
  assert.deepEqual(decide({ mode: 'trust', rules: [{ tool: 'place_order', effect: 'deny' }] }),
    { verdict: 'deny', reason: 'rule' });
  for (const mode of ['auto', 'trust'] as const) {
    assert.deepEqual(decide({ mode, rules: [{ tool: 'place_order', effect: 'ask' }] }),
      { verdict: 'ask', reason: 'rule' });
  }
  assert.deepEqual(decide({ mode: 'ask', rules: [{ tool: 'place_order', effect: 'allow' }] }),
    { verdict: 'run', reason: 'rule' });
});

test('the first rule that matches wins', () => {
  const rules = [
    { tool: 'place_order', effect: 'allow' as const },
    { tool: 'place_order', effect: 'deny' as const },
  ];
  assert.equal(decide({ mode: 'ask', rules }).verdict, 'run');
  assert.equal(decide({ mode: 'ask', rules: rules.toReversed() }).verdict, 'deny');
});

test('a rule with a `when` matches only the calls whose arguments it accepts', () => {
  const rules = [{ tool: 'place_order', when: (args: Record<string, unknown>) => Number(args.total) > 100,
    effect: 'ask' as const }];
  assert.deepEqual(decide({ mode: 'trust', rules }, ORDER, [], { total: 250 }), { verdict: 'ask', reason: 'rule' });
  assert.deepEqual(decide({ mode: 'trust', rules }, ORDER, [], { total: 20 }), { verdict: 'run', reason: 'mode' });
});

test('a `when` that throws holds the call back and never lets it through', () => {
  const broken = () => {
    throw new Error('total is missing');
  };
  assert.equal(decide({ mode: 'trust', rules: [{ tool: 'place_order', when: broken, effect: 'ask' }] }).verdict, 'ask');
  assert.equal(decide({ mode: 'ask', rules: [{ tool: 'place_order', when: broken, effect: 'allow' }] }).verdict, 'ask');
});

test('verify and cosign rules settle a call before the mode, and Auto and Trust never bypass them', () => {
  for (const effect of ['verify', 'cosign'] as const) {
    for (const mode of ['ask', 'auto', 'trust'] as const) {
      const rules = [{ tool: 'place_order', effect }];
      assert.deepEqual(decide({ mode, rules }), { verdict: effect, reason: 'rule' }, `${effect} in ${mode}`);
      assert.deepEqual(
        decide({ mode, rules }, ORDER, ['place_order']),
        { verdict: effect, reason: 'rule' },
        `${effect} is not skipped by an approved kind`,
      );
      assert.deepEqual(
        decide({ mode, rules: [{ tool: 'search_books', effect }] }, SEARCH),
        { verdict: effect, reason: 'rule' },
        `${effect} is not skipped by readOnlyHint`,
      );
    }
  }
});

test('a rule may ask for both verify and cosign on one call, and Auto and Trust never bypass it', () => {
  for (const effect of [['verify', 'cosign'], ['cosign', 'verify']] as const) {
    for (const mode of ['ask', 'auto', 'trust'] as const) {
      assert.deepEqual(
        decide({ mode, rules: [{ tool: 'place_order', effect }] }),
        { verdict: 'verifyAndCosign', reason: 'rule' },
        `${effect.join('+')} in ${mode}`,
      );
    }
  }
});

test('a `when` that throws holds back verify, cosign and combined rules', () => {
  const broken = () => {
    throw new Error('amount is missing');
  };
  assert.equal(
    decide({ mode: 'trust', rules: [{ tool: 'place_order', when: broken, effect: 'verify' }] }).verdict,
    'verify',
  );
  assert.equal(
    decide({ mode: 'trust', rules: [{ tool: 'place_order', when: broken, effect: 'cosign' }] }).verdict,
    'cosign',
  );
  assert.equal(
    decide({ mode: 'trust', rules: [{ tool: 'place_order', when: broken, effect: ['verify', 'cosign'] }] }).verdict,
    'verifyAndCosign',
  );
});

// From the audit of 15 December 2026: a predicate that returns anything but a boolean, as a site's JavaScript can.
const NOT_BOOLEAN: unknown[] = [1, 'yes', 'false', 0, '', {}, [], undefined, null, Number.NaN];
const HOLDING: ApprovalRule['effect'][] = ['ask', 'deny', 'verify', 'cosign', ['verify', 'cosign']];

test('a rule that holds a call back matches unless its `when` returns exactly false, in every mode', () => {
  for (const effect of HOLDING) {
    const verdict = decide({ mode: 'trust', rules: [{ tool: 'place_order', effect }] }).verdict;
    for (const value of NOT_BOOLEAN) {
      for (const mode of ['ask', 'auto', 'trust'] as const) {
        const rules = [{ tool: 'place_order', when: () => value as boolean, effect }];
        assert.deepEqual(decide({ mode, rules }), { verdict, reason: 'rule' },
          `${JSON.stringify(effect)} with when() returning ${String(value)} in ${mode}`);
      }
    }
    const missed = [{ tool: 'place_order', when: () => false, effect }];
    assert.deepEqual(decide({ mode: 'trust', rules: missed }), { verdict: 'run', reason: 'mode' });
  }
});

test('an allow rule matches only when its `when` returns exactly true, so a mistake asks more', () => {
  for (const value of NOT_BOOLEAN) {
    const rules = [{ tool: 'place_order', when: () => value as boolean, effect: 'allow' as const }];
    assert.deepEqual(decide({ mode: 'ask', rules }), { verdict: 'ask', reason: 'mode' }, String(value));
  }
  const rules = [{ tool: 'place_order', when: () => true, effect: 'allow' as const }];
  assert.deepEqual(decide({ mode: 'ask', rules }), { verdict: 'run', reason: 'rule' });
});

test('a kind the visitor approved for the conversation runs, after the rules and before the mode', () => {
  assert.deepEqual(decide({ mode: 'ask' }, ORDER, ['place_order']), { verdict: 'run', reason: 'kind' });
  assert.deepEqual(decide({ mode: 'auto' }, ORDER, ['place_order']), { verdict: 'run', reason: 'kind' });
  const asked = decide({ mode: 'ask', rules: [{ tool: 'place_order', effect: 'ask' }] }, ORDER, ['place_order']);
  assert.deepEqual(asked, { verdict: 'ask', reason: 'rule' }, 'a rule that asks is not skipped by an approved kind');
});

test('a tool annotated readOnlyHint runs with no card and no classifier, unless a rule says otherwise', () => {
  assert.deepEqual(decide({ mode: 'ask' }, SEARCH), { verdict: 'run', reason: 'readOnly' });
  assert.deepEqual(decide({ mode: 'auto' }, SEARCH), { verdict: 'run', reason: 'readOnly' });
  assert.equal(decide({ mode: 'ask', rules: [{ tool: 'search_books', effect: 'deny' }] }, SEARCH).verdict, 'deny');
  const hinted = { ...ORDER, annotations: { readOnlyHint: false, destructiveHint: true } };
  assert.equal(decide({ mode: 'ask' }, hinted).verdict, 'ask');
});

test('a rule names a tool by its name, a name with * or a regular expression', () => {
  assert.ok(namesTool('place_order', 'place_order'));
  assert.ok(!namesTool('place_order', 'place_order_now'));
  assert.ok(namesTool('delete_*', 'delete_review'));
  assert.ok(!namesTool('delete_*', 'undelete_review'));
  assert.ok(namesTool('*.order', '.order'), 'the dot of a name is a dot');
  assert.ok(!namesTool('*.order', 'xorder'));
  const global = /^send_/g;
  assert.ok(namesTool(global, 'send_email') && namesTool(global, 'send_email'), 'a global pattern keeps no position');
});

test('a policy with an unknown mode or effect is refused where the site sets it (review of #456 by @sattwikbhakta26)',
  () => {
    const typo = { tool: 'delete_order', effect: 'cosing' } as unknown as ApprovalRule;
    assert.throws(() => approvalPolicyOf({ rules: [typo] }), /cosing/);
    const twice = { tool: 'x', effect: ['verify', 'verify'] } as unknown as ApprovalRule;
    assert.throws(() => approvalPolicyOf({ rules: [twice] }), TypeError);
    assert.throws(() => approvalPolicyOf('Auto mode' as ApprovalMode), /approval mode/);
    assert.throws(() => approvalPolicyOf({ mode: 'manual' as ApprovalMode }), /approval mode/);
    const known: ApprovalRule[] = ['allow', 'ask', 'deny', 'verify', 'cosign'].map((effect) => (
      { tool: 'x', effect: effect as ApprovalRule['effect'] }));
    assert.doesNotThrow(() => approvalPolicyOf({ mode: 'trust', rules: [...known,
      { tool: 'y', effect: ['cosign', 'verify'] }] }));
  });
