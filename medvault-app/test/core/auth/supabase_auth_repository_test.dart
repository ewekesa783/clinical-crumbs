import 'package:flutter_test/flutter_test.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import 'package:medvault_app/core/auth/supabase_auth_repository.dart';

class FakeAuthClient implements AuthClient {
  String? receivedEmail;
  String? receivedPassword;
  String? resetEmail;
  int signOutCalls = 0;
  String? googleRedirectTo;
  bool googleSignInResult = true;

  @override
  User? get currentUser => null;

  @override
  Session? get currentSession => null;

  @override
  Stream<AuthState> get onAuthStateChange =>
      Stream.value(const AuthState(AuthChangeEvent.signedOut, null));

  @override
  Future<AuthResponse> signUp({
    String? email,
    required String password,
  }) async {
    receivedEmail = email;
    receivedPassword = password;
    // A user may be created without a session when email confirmation
    // is required.
    return AuthResponse();
  }

  @override
  Future<AuthResponse> signInWithPassword({
    String? email,
    required String password,
  }) async {
    receivedEmail = email;
    receivedPassword = password;
    return AuthResponse();
  }

  @override
  Future<bool> signInWithGoogle({required String redirectTo}) async {
    googleRedirectTo = redirectTo;
    return googleSignInResult;
  }

  @override
  Future<void> signOut() async {
    signOutCalls++;
  }

  @override
  Future<void> resetPasswordForEmail(String email) async {
    resetEmail = email;
  }
}

void main() {
  late FakeAuthClient client;
  late SupabaseAuthRepository repository;

  setUp(() {
    client = FakeAuthClient();
    repository = SupabaseAuthRepository(client);
  });

  test('normalizes email during registration and preserves password', () async {
    final response = await repository.signUp(
      email: '  Student@Example.COM ',
      password: 'secure-password',
    );

    expect(client.receivedEmail, 'student@example.com');
    expect(client.receivedPassword, 'secure-password');
    expect(response.session, isNull);
  });

  test('normalizes email during sign in', () async {
    await repository.signIn(
      email: '  Student@Example.COM ',
      password: 'secure-password',
    );

    expect(client.receivedEmail, 'student@example.com');
    expect(client.receivedPassword, 'secure-password');
  });

  test('requests password reset using normalized email', () async {
    await repository.sendPasswordResetEmail('  Student@Example.COM ');

    expect(client.resetEmail, 'student@example.com');
  });

  test('starts Google sign in with the app callback URI', () async {
    final result = await repository.signInWithGoogle();

    expect(result, isTrue);
    expect(
      client.googleRedirectTo,
      SupabaseAuthRepository.googleRedirectUri,
    );
  });

  test('signs out through the authentication client', () async {
    await repository.signOut();

    expect(client.signOutCalls, 1);
  });

  test('exposes the authentication state stream', () async {
    final event = await repository.authStateChanges.first;

    expect(event.event, AuthChangeEvent.signedOut);
    expect(event.session, isNull);
  });

  test('exposes the current user and session', () {
    expect(repository.currentUser, isNull);
    expect(repository.currentSession, isNull);
  });
}
