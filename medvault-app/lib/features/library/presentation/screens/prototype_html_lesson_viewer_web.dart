// ignore_for_file: avoid_web_libraries_in_flutter
import 'dart:async';
import 'dart:convert';
import 'dart:html' as html;
import 'dart:ui_web' as ui_web;

import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'question_bank_html_progress_bridge.dart';

class PrototypeHtmlLessonViewer extends StatefulWidget {
  const PrototypeHtmlLessonViewer({
    required this.html,
    required this.resourceUuid,
    super.key,
  });

  final String html;
  final String resourceUuid;

  @override
  State<PrototypeHtmlLessonViewer> createState() =>
      _PrototypeHtmlLessonViewerState();
}

class _PrototypeHtmlLessonViewerState extends State<PrototypeHtmlLessonViewer> {
  static int _nextViewId = 0;

  late final String _viewType;
  late final html.IFrameElement _iframe;
  StreamSubscription<html.MessageEvent>? _messageSubscription;
  StreamSubscription<html.Event>? _loadSubscription;

  String? _error;

  String get _scrollKey => 'clinical_crumbs_html_scroll_${widget.resourceUuid}';
  String get _progressKey =>
      'clinical_crumbs_html_progress_${widget.resourceUuid}';

  @override
  void initState() {
    super.initState();

    _viewType = 'clinical-crumbs-html-${_nextViewId++}';
    _iframe = html.IFrameElement()
      ..style.border = '0'
      ..style.width = '100%'
      ..style.height = '100%'
      ..setAttribute('sandbox', 'allow-scripts allow-forms allow-modals')
      ..setAttribute('referrerpolicy', 'no-referrer');

    _messageSubscription = html.window.onMessage.listen(_handleMessage);
    _loadSubscription = _iframe.onLoad.listen((_) {
      _restoreScrollOffset();
    });

    ui_web.platformViewRegistry.registerViewFactory(
      _viewType,
      (int viewId) => _iframe,
    );

    _loadHtml();
  }

  String _instrumentHtml(String source) {
    const script = r'''
<script>
(() => {
  let lastSent = -1;

  const reportScroll = () => {
    const offset = Math.round(window.scrollY);
    if (offset !== lastSent) {
      lastSent = offset;
      parent.postMessage('CC_SCROLL:' + offset, '*');
    }
  };

  window.addEventListener('scroll', reportScroll, { passive: true });

  window.addEventListener('message', (event) => {
    if (typeof event.data !== 'string' ||
        !event.data.startsWith('CC_RESTORE:')) return;

    const offset = Number(event.data.substring(11));
    if (Number.isFinite(offset) && offset >= 0) {
      window.scrollTo(0, offset);
      reportScroll();
    }
  });

  window.addEventListener('load', reportScroll);
})();
</script>
''';

    final closingBody = RegExp(r'</body\s*>', caseSensitive: false);
    if (closingBody.hasMatch(source)) {
      return source.replaceFirst(closingBody, '$script</body>');
    }
    return '$source$script';
  }

  void _loadHtml() {
    try {
      _iframe.srcdoc = _instrumentHtml(
        instrumentQuestionBankHtml(widget.html),
      );
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _error = 'The HTML lesson could not be loaded: $error';
      });
    }
  }

  void _handleMessage(html.MessageEvent event) {
    final data = event.data;
    if (data is! String) return;

    if (data.startsWith('CC_SCROLL:')) {
      final offset = double.tryParse(data.substring(10));
      if (offset != null && offset.isFinite && offset >= 0) {
        _saveScrollOffset(offset);
      }
      return;
    }

    if (!data.startsWith('CC_QB:')) return;
    try {
      final message = jsonDecode(data.substring(6));
      if (message is! Map<String, dynamic>) return;

      switch (message['type']) {
        case 'ready':
          _restoreQuestionBankProgress();
          break;
        case 'save':
          _saveQuestionBankProgress(message);
          break;
        case 'reset':
          _clearQuestionBankProgress();
          break;
      }
    } catch (_) {
      // Malformed messages must not interrupt reading.
    }
  }

  Future<void> _restoreQuestionBankProgress() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final saved = prefs.getString(_progressKey);
      final progress = saved == null
          ? <String, dynamic>{'page': 0, 'state': <String, int>{}}
          : jsonDecode(saved);

      final payload = progress is Map
          ? jsonEncode(progress)
          : jsonEncode({'page': 0, 'state': <String, int>{}});

      _iframe.contentWindow?.postMessage('CC_QB_RESTORE:$payload', '*');
    } catch (_) {
      _iframe.contentWindow?.postMessage(
        'CC_QB_RESTORE:${jsonEncode({'page': 0, 'state': <String, int>{}})}',
        '*',
      );
    }
  }

  Future<void> _saveQuestionBankProgress(Map<String, dynamic> message) async {
    try {
      final page = message['page'];
      final state = message['state'];
      if (page is! int || page < 0 || state is! Map) return;

      final progress = <String, dynamic>{
        'page': page,
        'state': state.map((key, value) => MapEntry(key.toString(), value)),
      };
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(_progressKey, jsonEncode(progress));
    } catch (_) {
      // Progress storage must not interrupt reading.
    }
  }

  Future<void> _clearQuestionBankProgress() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.remove(_progressKey);
    } catch (_) {
      // A storage failure must not interrupt the reset interaction.
    }
  }

  Future<void> _saveScrollOffset(double offset) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setDouble(_scrollKey, offset);
    } catch (_) {
      // A storage failure must not interrupt reading.
    }
  }

  Future<void> _restoreScrollOffset() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final offset = prefs.getDouble(_scrollKey) ?? 0;

      for (var attempt = 0; attempt < 8; attempt++) {
        await Future<void>.delayed(const Duration(milliseconds: 250));
        if (!mounted) return;
        _iframe.contentWindow?.postMessage('CC_RESTORE:$offset', '*');
      }
    } catch (_) {
      // Scroll restoration must not interrupt reading.
    }
  }

  @override
  void didUpdateWidget(covariant PrototypeHtmlLessonViewer oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.html != widget.html) {
      _error = null;
      _loadHtml();
    }
  }

  @override
  void dispose() {
    _messageSubscription?.cancel();
    _loadSubscription?.cancel();
    _iframe.src = 'about:blank';
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Stack(
      fit: StackFit.expand,
      children: [
        HtmlElementView(viewType: _viewType),
        if (_error != null)
          Positioned(
            left: 12,
            right: 12,
            top: 12,
            child: Material(
              color: Theme.of(context).colorScheme.errorContainer,
              borderRadius: BorderRadius.circular(12),
              child: Padding(
                padding: const EdgeInsets.all(12),
                child: Text(_error!),
              ),
            ),
          ),
      ],
    );
  }
}
