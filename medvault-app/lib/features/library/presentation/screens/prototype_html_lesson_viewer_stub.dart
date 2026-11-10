import 'package:flutter/material.dart';

class PrototypeHtmlLessonViewer extends StatelessWidget {
  const PrototypeHtmlLessonViewer({
    required this.html,
    required this.resourceUuid,
    super.key,
  });

  final String html;
  final String resourceUuid;

  @override
  Widget build(BuildContext context) => const Center(
        child: Text('HTML lesson viewing is not supported on this platform.'),
      );
}
