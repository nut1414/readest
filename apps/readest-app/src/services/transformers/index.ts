import type { Transformer } from './types';
import { footnoteTransformer } from './footnote';
import { languageTransformer } from './language';
import { punctuationTransformer } from './punctuation';
import { whitespaceTransformer } from './whitespace';
import { blankLinesTransformer } from './blankLines';
import { sanitizerTransformer } from './sanitizer';
import { simpleccTransformer } from './simplecc';
import { styleTransformer } from './style';
import { proofreadTransformer } from './proofread';
import { warichuTransformer } from './warichu';
import { nbspTransformer } from './nbsp';
import { epubSwitchTransformer } from './epubSwitch';
import { migakuTransformer } from './migaku';

export const availableTransformers: Transformer[] = [
  epubSwitchTransformer,
  punctuationTransformer,
  footnoteTransformer,
  languageTransformer,
  styleTransformer,
  whitespaceTransformer,
  blankLinesTransformer,
  sanitizerTransformer,
  simpleccTransformer,
  nbspTransformer,
  proofreadTransformer,
  warichuTransformer,
  migakuTransformer,
  // Add more transformers here
];
