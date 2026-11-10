import 'dart:io';

Future<bool> localPdfFileExists(String path) => File(path).exists();
