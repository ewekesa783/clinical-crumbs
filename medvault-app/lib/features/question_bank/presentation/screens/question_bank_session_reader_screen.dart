import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/constants/spacing_tokens.dart';
import '../../../library/presentation/screens/prototype_html_lesson_viewer.dart';
import '../../../library/presentation/screens/prototype_lesson_renderer.dart';
import '../providers/question_bank_session_reader_provider.dart';

class QuestionBankSessionReaderScreen extends ConsumerWidget {
  const QuestionBankSessionReaderScreen({
    required this.sessionUuid,
    super.key,
  });

  final String sessionUuid;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final sessionAsync =
        ref.watch(questionBankSessionReaderProvider(sessionUuid));

    return sessionAsync.when(
      loading: () => Scaffold(
        appBar: AppBar(title: const Text('Question Bank')),
        body: const Center(child: CircularProgressIndicator()),
      ),
      error: (error, stackTrace) => Scaffold(
        appBar: AppBar(title: const Text('Question Bank')),
        body: Center(
          child: Padding(
            padding: const EdgeInsets.all(AppSpacing.xl),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                const Icon(Icons.quiz_outlined, size: 40),
                const SizedBox(height: AppSpacing.md),
                Text(
                  'Unable to open this question session.',
                  style: Theme.of(context).textTheme.titleMedium,
                  textAlign: TextAlign.center,
                ),
                const SizedBox(height: AppSpacing.sm),
                Text(
                  'The session may have been removed or its package may be missing or invalid.',
                  style: Theme.of(context).textTheme.bodyMedium,
                  textAlign: TextAlign.center,
                ),
                const SizedBox(height: AppSpacing.md),
                SelectableText(
                  'Diagnostic: $error',
                  style: Theme.of(context).textTheme.bodySmall,
                  textAlign: TextAlign.left,
                ),
              ],
            ),
          ),
        ),
      ),
      data: (session) => Scaffold(
        appBar: AppBar(title: Text(session.title)),
        body: session.lesson != null
            ? PrototypeLessonRenderer(
                lesson: session.lesson!,
                resourceUuid: sessionUuid,
                assets: session.assets,
                onChooseAnother: () => Navigator.of(context).maybePop(),
              )
            : PrototypeHtmlLessonViewer(
                html: session.html!,
                resourceUuid: sessionUuid,
              ),
      ),
    );
  }
}
